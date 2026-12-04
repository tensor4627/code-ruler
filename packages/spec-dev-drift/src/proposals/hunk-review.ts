import { randomUUID } from 'node:crypto'
import type { StateDatabase, RevisionState } from '../storage/db.ts'
import { ApplyService, type ApplyResult } from './apply.ts'
import {
  ProposalService,
  type DecideResult,
  type FileChangeInput,
  type ProjectBinding,
  type ReviewFileView,
  type ReviewView,
} from './service.ts'

export type AnnotationLineSide = 'old' | 'new' | 'context'
export type AnnotationStatus = 'open' | 'submitted' | 'resolved'

export interface ReviewAnnotation {
  readonly annotationId: string
  readonly projectId: string
  readonly worktreeId: string
  readonly proposalId: string
  readonly revision: number
  readonly filePath: string
  readonly hunkIndex: number | null
  readonly lineSide: AnnotationLineSide | null
  readonly lineNumber: number | null
  readonly quote: string | null
  readonly comment: string
  readonly status: AnnotationStatus
  readonly createdAt: string
  readonly updatedAt: string
}

export interface WorkspaceProposalSummary {
  readonly proposalId: string
  readonly title: string
  readonly currentRevision: number
  readonly state: RevisionState
  readonly reviewDigest: string
  readonly shortCode: string
  readonly fileCount: number
  readonly hunkCount: number
  readonly openAnnotationCount: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface SelectedHunkRef {
  readonly path: string
  readonly hunkIndex: number
}

export type ReconstructFileResult =
  | {
      readonly ok: true
      readonly changed: boolean
      readonly afterText: string | null
    }
  | {
      readonly ok: false
      readonly kind: 'hunk_mismatch'
      readonly message: string
    }

export type ApproveReviewResult =
  | {
      readonly ok: true
      readonly mode: 'approve_all' | 'approve_selected'
      readonly appliedProposalId: string
      readonly appliedHunkCount: number
      readonly remainingHunkCount: number
      readonly decision: Extract<DecideResult, { readonly ok: true }>
      readonly apply: Extract<ApplyResult, { readonly ok: true }>
      readonly review: ReviewView | null
      readonly annotations: readonly ReviewAnnotation[]
    }
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly message: string
      readonly detail?: unknown
    }

export type ReturnReviewResult =
  | {
      readonly ok: true
      readonly decision: Extract<DecideResult, { readonly ok: true }>
      readonly annotationCount: number
      readonly revisionPrompt: string
      readonly review: ReviewView | null
      readonly annotations: readonly ReviewAnnotation[]
    }
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly message: string
    }

function splitLinesRaw(text: string): string[] {
  if (text.length === 0) return []
  const lines: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines.push(text.slice(start, i + 1))
      start = i + 1
    }
  }
  if (start < text.length) {
    lines.push(text.slice(start))
  }
  return lines
}

/**
 * Reconstruct the exact resulting text for a single proposal file when only
 * `selectedHunkIndices` are accepted (Word Track Changes partial accept).
 */
export function reconstructSelectedFileText(
  file: ReviewFileView,
  selectedHunkIndices: ReadonlySet<number>,
): ReconstructFileResult {
  if (selectedHunkIndices.size === 0) {
    return { ok: true, changed: false, afterText: file.beforeText }
  }

  if (file.op === 'add' || file.op === 'delete' || file.hunks.length === 0) {
    // Single atomic file-level unit represented by hunk index 0.
    if (selectedHunkIndices.has(0)) {
      return {
        ok: true,
        changed: file.beforeText !== file.afterText,
        afterText: file.afterText,
      }
    }
    return { ok: true, changed: false, afterText: file.beforeText }
  }

  if (file.beforeText === null) {
    return {
      ok: false,
      kind: 'hunk_mismatch',
      message: `Modified file ${file.path} is missing beforeText baseline.`,
    }
  }

  const rawBeforeLines = splitLinesRaw(file.beforeText)
  const outChunks: string[] = []
  let cursor = 0

  for (let hunkIdx = 0; hunkIdx < file.hunks.length; hunkIdx += 1) {
    if (!selectedHunkIndices.has(hunkIdx)) {
      continue
    }

    const hunk = file.hunks[hunkIdx]
    const startIdx = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1
    const endIdx = startIdx + hunk.oldCount

    if (startIdx < cursor || endIdx > rawBeforeLines.length) {
      return {
        ok: false,
        kind: 'hunk_mismatch',
        message: `Hunk #${hunkIdx} in ${file.path} is out of bounds (${startIdx}..${endIdx}, cursor=${cursor}, total=${rawBeforeLines.length}).`,
      }
    }

    for (let i = cursor; i < startIdx; i += 1) {
      outChunks.push(rawBeforeLines[i])
    }

    let verifyIdx = startIdx
    for (const line of hunk.lines) {
      const rendered = `${line.content}${line.hasNewline ? '\n' : ''}`
      if (line.kind === 'context') {
        if (verifyIdx >= rawBeforeLines.length || rawBeforeLines[verifyIdx] !== rendered) {
          return {
            ok: false,
            kind: 'hunk_mismatch',
            message: `Context mismatch in ${file.path} hunk #${hunkIdx} at old line ${verifyIdx + 1}.`,
          }
        }
        outChunks.push(rawBeforeLines[verifyIdx])
        verifyIdx += 1
      } else if (line.kind === 'del') {
        if (verifyIdx >= rawBeforeLines.length || rawBeforeLines[verifyIdx] !== rendered) {
          return {
            ok: false,
            kind: 'hunk_mismatch',
            message: `Deleted line mismatch in ${file.path} hunk #${hunkIdx} at old line ${verifyIdx + 1}.`,
          }
        }
        verifyIdx += 1
      } else {
        outChunks.push(rendered)
      }
    }

    if (verifyIdx !== endIdx) {
      return {
        ok: false,
        kind: 'hunk_mismatch',
        message: `Hunk #${hunkIdx} in ${file.path} consumed ${verifyIdx - startIdx} old lines, expected ${hunk.oldCount}.`,
      }
    }

    cursor = endIdx
  }

  for (let i = cursor; i < rawBeforeLines.length; i += 1) {
    outChunks.push(rawBeforeLines[i])
  }

  const nextText = outChunks.join('')
  return {
    ok: true,
    changed: nextText !== file.beforeText,
    afterText: nextText,
  }
}

function mapAnnotationRow(row: Record<string, unknown>): ReviewAnnotation {
  return {
    annotationId: String(row.annotation_id),
    projectId: String(row.project_id),
    worktreeId: String(row.worktree_id),
    proposalId: String(row.proposal_id),
    revision: Number(row.revision),
    filePath: String(row.file_path),
    hunkIndex: typeof row.hunk_index === 'number' ? row.hunk_index : null,
    lineSide: row.line_side ? (String(row.line_side) as AnnotationLineSide) : null,
    lineNumber: typeof row.line_number === 'number' ? row.line_number : null,
    quote: typeof row.quote === 'string' ? row.quote : null,
    comment: String(row.comment),
    status: String(row.status) as AnnotationStatus,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

export class HunkReviewService {
  private readonly storage: StateDatabase
  private readonly proposals: ProposalService
  private readonly applyService: ApplyService

  constructor(storage: StateDatabase) {
    this.storage = storage
    this.proposals = new ProposalService(storage)
    this.applyService = new ApplyService(storage)
  }

  listWorkspaceProposals(binding: ProjectBinding): WorkspaceProposalSummary[] {
    const { projectId, worktreeId } = this.proposals.ensureProject(binding)
    const rows = this.storage
      .stmt(
        `SELECT p.proposal_id, p.title, p.current_revision, p.created_at, p.updated_at,
                r.revision_id, r.state, r.review_digest, r.short_code
         FROM proposals p
         JOIN revisions r
           ON r.project_id = p.project_id
          AND r.worktree_id = p.worktree_id
          AND r.proposal_id = p.proposal_id
          AND r.revision = p.current_revision
         WHERE p.project_id = ? AND p.worktree_id = ?
         ORDER BY p.updated_at DESC, p.created_at DESC`,
      )
      .all(projectId, worktreeId) as Array<{
      proposal_id: string
      title: string
      current_revision: number
      created_at: string
      updated_at: string
      revision_id: string
      state: RevisionState
      review_digest: string
      short_code: string
    }>

    return rows.map((row) => {
      const revView = this.proposals.getReview({
        ...binding,
        proposalId: row.proposal_id,
        revision: row.current_revision,
      })
      const fileCount = revView?.files.length ?? 0
      const hunkCount = revView
        ? revView.files.reduce((sum, f) => sum + Math.max(1, f.hunks.length), 0)
        : 0
      const countRow = this.storage
        .stmt(
          `SELECT COUNT(*) AS cnt
           FROM review_annotations
           WHERE project_id = ? AND worktree_id = ? AND proposal_id = ? AND revision = ? AND status = 'open'`,
        )
        .get(projectId, worktreeId, row.proposal_id, row.current_revision) as { cnt: number } | undefined

      return {
        proposalId: row.proposal_id,
        title: row.title,
        currentRevision: row.current_revision,
        state: row.state,
        reviewDigest: row.review_digest,
        shortCode: row.short_code,
        fileCount,
        hunkCount,
        openAnnotationCount: Number(countRow?.cnt ?? 0),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    })
  }

  listAnnotations(binding: ProjectBinding, proposalId: string, revision: number): ReviewAnnotation[] {
    const { projectId, worktreeId } = this.proposals.ensureProject(binding)
    const rows = this.storage
      .stmt(
        `SELECT annotation_id, project_id, worktree_id, proposal_id, revision,
                file_path, hunk_index, line_side, line_number, quote, comment, status,
                created_at, updated_at
         FROM review_annotations
         WHERE project_id = ? AND worktree_id = ? AND proposal_id = ? AND revision = ?
         ORDER BY created_at ASC`,
      )
      .all(projectId, worktreeId, proposalId, revision) as Array<Record<string, unknown>>
    return rows.map(mapAnnotationRow)
  }

  addAnnotation(
    binding: ProjectBinding,
    input: {
      readonly proposalId: string
      readonly revision: number
      readonly filePath: string
      readonly hunkIndex?: number | null
      readonly lineSide?: AnnotationLineSide | null
      readonly lineNumber?: number | null
      readonly quote?: string | null
      readonly comment: string
    },
  ): ReviewAnnotation {
    const comment = input.comment.trim()
    if (!comment) {
      throw new Error('Annotation comment must be a non-empty string.')
    }
    const { projectId, worktreeId } = this.proposals.ensureProject(binding)
    const now = new Date().toISOString()
    const annotationId = `ANN-${randomUUID().slice(0, 12)}`
    const hunkIndex =
      typeof input.hunkIndex === 'number' && Number.isInteger(input.hunkIndex) && input.hunkIndex >= 0
        ? input.hunkIndex
        : null
    const lineSide =
      input.lineSide === 'old' || input.lineSide === 'new' || input.lineSide === 'context'
        ? input.lineSide
        : null
    const lineNumber =
      typeof input.lineNumber === 'number' && Number.isInteger(input.lineNumber) && input.lineNumber > 0
        ? input.lineNumber
        : null
    const quote = typeof input.quote === 'string' && input.quote.length > 0 ? input.quote.slice(0, 400) : null

    this.storage.inTransaction(() => {
      this.storage
        .stmt(
          `INSERT INTO review_annotations (
            annotation_id, project_id, worktree_id, proposal_id, revision,
            file_path, hunk_index, line_side, line_number, quote, comment, status,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
        )
        .run(
          annotationId,
          projectId,
          worktreeId,
          input.proposalId,
          input.revision,
          input.filePath.trim(),
          hunkIndex,
          lineSide,
          lineNumber,
          quote,
          comment,
          now,
          now,
        )
    })

    const row = this.storage
      .stmt(
        `SELECT annotation_id, project_id, worktree_id, proposal_id, revision,
                file_path, hunk_index, line_side, line_number, quote, comment, status,
                created_at, updated_at
         FROM review_annotations WHERE annotation_id = ?`,
      )
      .get(annotationId) as Record<string, unknown>
    return mapAnnotationRow(row)
  }

  updateAnnotation(annotationId: string, comment: string): ReviewAnnotation | null {
    const trimmed = comment.trim()
    if (!trimmed) {
      throw new Error('Annotation comment must be a non-empty string.')
    }
    const now = new Date().toISOString()
    const res = this.storage.inTransaction(() => {
      return this.storage
        .stmt(`UPDATE review_annotations SET comment = ?, updated_at = ? WHERE annotation_id = ?`)
        .run(trimmed, now, annotationId)
    })
    if (Number(res.changes) === 0) return null
    const row = this.storage
      .stmt(
        `SELECT annotation_id, project_id, worktree_id, proposal_id, revision,
                file_path, hunk_index, line_side, line_number, quote, comment, status,
                created_at, updated_at
         FROM review_annotations WHERE annotation_id = ?`,
      )
      .get(annotationId) as Record<string, unknown> | undefined
    return row ? mapAnnotationRow(row) : null
  }

  deleteAnnotation(annotationId: string): boolean {
    const res = this.storage.inTransaction(() => {
      return this.storage.stmt(`DELETE FROM review_annotations WHERE annotation_id = ?`).run(annotationId)
    })
    return Number(res.changes) > 0
  }

  approveAllAndApply(
    binding: ProjectBinding,
    args: {
      readonly proposalId: string
      readonly revision: number
      readonly digest: string
      readonly comment?: string
      readonly sessionId?: string
    },
  ): ApproveReviewResult {
    const existing = this.proposals.getReview({
      ...binding,
      proposalId: args.proposalId,
      revision: args.revision,
    })
    if (!existing) {
      return { ok: false, status: 404, code: 'not_found', message: `Proposal ${args.proposalId}@${args.revision} not found.` }
    }
    if (existing.reviewDigest !== args.digest) {
      return {
        ok: false,
        status: 409,
        code: 'digest_mismatch',
        message: 'Proposal digest mismatch; refresh the review view before deciding.',
      }
    }
    if (existing.state === 'draft') {
      const reqRes = this.proposals.requestReview({
        ...binding,
        proposalId: args.proposalId,
        revision: args.revision,
      })
      if (!reqRes.ok) {
        return { ok: false, status: 400, code: reqRes.kind, message: reqRes.message }
      }
    }

    const totalHunkCount = existing.files.reduce((sum, f) => sum + Math.max(1, f.hunks.length), 0)
    const dec = this.proposals.decide({
      ...binding,
      proposalId: args.proposalId,
      revision: args.revision,
      digest: args.digest,
      decision: 'approve',
      comment: args.comment?.trim() || 'Approved all changes from CodeRuler Review UI.',
      source: {
        kind: 'code_ruler_ui',
        mode: 'approve_all',
        ...(args.sessionId ? { sessionId: args.sessionId } : {}),
        reviewDigest: args.digest,
      },
      opId: `ui-all-${randomUUID()}`,
    })
    if (!dec.ok) {
      return { ok: false, status: 409, code: dec.kind, message: dec.message, detail: dec }
    }

    const app = this.applyService.applyApproved(dec.decisionId)
    if (!app.ok) {
      return { ok: false, status: 409, code: app.kind, message: app.message, detail: app }
    }

    const now = new Date().toISOString()
    this.storage.inTransaction(() => {
      this.storage
        .stmt(
          `UPDATE review_annotations
           SET status = 'resolved', updated_at = ?
           WHERE project_id = ? AND worktree_id = ? AND proposal_id = ? AND revision = ? AND status = 'open'`,
        )
        .run(now, existing.projectId, existing.worktreeId, args.proposalId, args.revision)
    })

    const refreshed = this.proposals.getReview({
      ...binding,
      proposalId: args.proposalId,
      revision: args.revision,
    })
    return {
      ok: true,
      mode: 'approve_all',
      appliedProposalId: args.proposalId,
      appliedHunkCount: totalHunkCount,
      remainingHunkCount: 0,
      decision: dec,
      apply: app,
      review: refreshed,
      annotations: this.listAnnotations(binding, args.proposalId, args.revision),
    }
  }

  approveSelectedHunks(
    binding: ProjectBinding,
    args: {
      readonly proposalId: string
      readonly revision: number
      readonly digest: string
      readonly selectedHunks: readonly SelectedHunkRef[]
      readonly comment?: string
      readonly sessionId?: string
    },
  ): ApproveReviewResult {
    const existing = this.proposals.getReview({
      ...binding,
      proposalId: args.proposalId,
      revision: args.revision,
    })
    if (!existing) {
      return { ok: false, status: 404, code: 'not_found', message: `Proposal ${args.proposalId}@${args.revision} not found.` }
    }
    if (existing.reviewDigest !== args.digest) {
      return {
        ok: false,
        status: 409,
        code: 'digest_mismatch',
        message: 'Proposal digest mismatch; refresh the review view before deciding.',
      }
    }
    if (existing.state !== 'pending_review' && existing.state !== 'draft') {
      return {
        ok: false,
        status: 409,
        code: 'invalid_state',
        message: `Proposal ${args.proposalId}@${args.revision} is in state '${existing.state}' and cannot be partially approved.`,
      }
    }

    const selectedByPath = new Map<string, Set<number>>()
    let totalSelectableHunks = 0
    for (const file of existing.files) {
      totalSelectableHunks += Math.max(1, file.hunks.length)
      selectedByPath.set(file.path, new Set<number>())
    }

    for (const item of args.selectedHunks) {
      const file = existing.files.find((f) => f.path === item.path)
      if (!file) {
        return {
          ok: false,
          status: 400,
          code: 'invalid_hunk_ref',
          message: `Path '${item.path}' is not part of proposal ${args.proposalId}@${args.revision}.`,
        }
      }
      const maxIndex = Math.max(1, file.hunks.length) - 1
      if (!Number.isInteger(item.hunkIndex) || item.hunkIndex < 0 || item.hunkIndex > maxIndex) {
        return {
          ok: false,
          status: 400,
          code: 'invalid_hunk_ref',
          message: `Hunk index ${item.hunkIndex} out of bounds for ${item.path} (max ${maxIndex}).`,
        }
      }
      selectedByPath.get(file.path)!.add(item.hunkIndex)
    }

    let selectedCount = 0
    for (const set of selectedByPath.values()) {
      selectedCount += set.size
    }

    if (selectedCount === 0) {
      return {
        ok: false,
        status: 400,
        code: 'no_hunks_selected',
        message: 'At least one hunk must be selected for partial approval.',
      }
    }

    if (selectedCount === totalSelectableHunks) {
      return this.approveAllAndApply(binding, args)
    }

    const partialChanges: FileChangeInput[] = []
    const remainingChanges: FileChangeInput[] = []

    for (const file of existing.files) {
      const selSet = selectedByPath.get(file.path) ?? new Set<number>()
      const recon = reconstructSelectedFileText(file, selSet)
      if (!recon.ok) {
        return { ok: false, status: 400, code: recon.kind, message: recon.message }
      }
      if (recon.changed) {
        partialChanges.push({ path: file.path, afterText: recon.afterText })
      }
      if (recon.afterText !== file.afterText) {
        remainingChanges.push({ path: file.path, afterText: file.afterText })
      }
    }

    if (partialChanges.length === 0) {
      return {
        ok: false,
        status: 400,
        code: 'empty_partial_diff',
        message: 'Selected hunks produced no effective file changes.',
      }
    }

    // Generate an audit-trailed child proposal within PROPOSAL_ID_RE (<= 80 chars).
    const suffix = `-p${Date.now().toString(36).slice(-4)}${randomUUID().slice(0, 3)}`
    const childProposalId = `${args.proposalId.slice(0, 80 - suffix.length)}${suffix}`

    const childCreated = this.proposals.createProposal({
      ...binding,
      proposalId: childProposalId,
      title: `[分条批准] ${existing.title}`,
      rationale:
        args.comment?.trim() ||
        `Partial approval (${selectedCount}/${totalSelectableHunks} hunks) cherry-picked from ${args.proposalId}@${args.revision}.`,
      evidenceVersion: `partial-from:${args.proposalId}@${args.revision}`,
      changes: partialChanges,
      requestReviewNow: true,
    })
    if (!childCreated.ok) {
      return {
        ok: false,
        status: 400,
        code: childCreated.kind,
        message: childCreated.message,
        detail: childCreated,
      }
    }

    const dec = this.proposals.decide({
      ...binding,
      proposalId: childProposalId,
      revision: childCreated.review.revision,
      digest: childCreated.review.reviewDigest,
      decision: 'approve',
      comment:
        args.comment?.trim() ||
        `Partial approval of ${selectedCount}/${totalSelectableHunks} hunks from ${args.proposalId}@${args.revision}.`,
      source: {
        kind: 'code_ruler_ui',
        mode: 'approve_selected',
        parentProposalId: args.proposalId,
        parentRevision: args.revision,
        selectedHunks: args.selectedHunks,
        ...(args.sessionId ? { sessionId: args.sessionId } : {}),
      },
      opId: `ui-part-${randomUUID()}`,
    })
    if (!dec.ok) {
      return { ok: false, status: 409, code: dec.kind, message: dec.message, detail: dec }
    }

    const app = this.applyService.applyApproved(dec.decisionId)
    if (!app.ok) {
      return { ok: false, status: 409, code: app.kind, message: app.message, detail: app }
    }

    const now = new Date().toISOString()
    let refreshedParent: ReviewView | null = null
    let targetRevision = args.revision

    if (remainingChanges.length > 0) {
      const revised = this.proposals.reviseProposal({
        ...binding,
        proposalId: args.proposalId,
        rationale: `${existing.rationale}\n\n[分条批准续审] 已批准并应用 ${selectedCount} 条修订（${childProposalId}），以下为剩余未批准变更。`,
        evidenceVersion: `${existing.evidenceVersion} (rebased after ${childProposalId})`,
        changes: remainingChanges,
        requestReviewNow: true,
      })
      if (!revised.ok) {
        return {
          ok: false,
          status: 500,
          code: revised.kind,
          message: `Applied ${childProposalId}, but failed to rebase remaining hunks on ${args.proposalId}: ${revised.message}`,
        }
      }
      refreshedParent = revised.review
      targetRevision = revised.review.revision

      // Migrate open annotations belonging to unapproved hunks onto the rebased revision.
      const existingAnnotations = this.listAnnotations(binding, args.proposalId, args.revision)
      const newHunkCounts = new Map<string, number>()
      for (const rf of refreshedParent.files) {
        newHunkCounts.set(rf.path, Math.max(1, rf.hunks.length))
      }

      this.storage.inTransaction(() => {
        for (const ann of existingAnnotations) {
          if (ann.status !== 'open') continue
          const fileSet = selectedByPath.get(ann.filePath)
          const wasApprovedHunk =
            ann.hunkIndex !== null && fileSet !== undefined && fileSet.has(ann.hunkIndex)

          if (wasApprovedHunk) {
            this.storage
              .stmt(`UPDATE review_annotations SET status = 'resolved', updated_at = ? WHERE annotation_id = ?`)
              .run(now, ann.annotationId)
            continue
          }

          let nextHunkIndex: number | null = ann.hunkIndex
          if (ann.filePath && nextHunkIndex !== null) {
            const newCount = newHunkCounts.get(ann.filePath)
            if (newCount === undefined) {
              // File has no remaining changes after partial apply -> resolve its note.
              this.storage
                .stmt(`UPDATE review_annotations SET status = 'resolved', updated_at = ? WHERE annotation_id = ?`)
                .run(now, ann.annotationId)
              continue
            }
            let approvedBefore = 0
            if (fileSet) {
              for (const idx of fileSet) {
                if (idx < nextHunkIndex) approvedBefore += 1
              }
            }
            nextHunkIndex = Math.max(0, Math.min(newCount - 1, nextHunkIndex - approvedBefore))
          }

          this.storage
            .stmt(
              `UPDATE review_annotations
               SET revision = ?, hunk_index = ?, updated_at = ?
               WHERE annotation_id = ?`,
            )
            .run(targetRevision, nextHunkIndex, now, ann.annotationId)
        }
      })
    } else {
      this.storage.inTransaction(() => {
        this.storage
          .stmt(
            `UPDATE review_annotations
             SET status = 'resolved', updated_at = ?
             WHERE project_id = ? AND worktree_id = ? AND proposal_id = ? AND revision = ? AND status = 'open'`,
          )
          .run(now, existing.projectId, existing.worktreeId, args.proposalId, args.revision)
      })
      refreshedParent = this.proposals.getReview({
        ...binding,
        proposalId: args.proposalId,
        revision: args.revision,
      })
    }

    return {
      ok: true,
      mode: 'approve_selected',
      appliedProposalId: childProposalId,
      appliedHunkCount: selectedCount,
      remainingHunkCount: Math.max(0, totalSelectableHunks - selectedCount),
      decision: dec,
      apply: app,
      review: refreshedParent,
      annotations: this.listAnnotations(binding, args.proposalId, targetRevision),
    }
  }

  returnWithAnnotations(
    binding: ProjectBinding,
    args: {
      readonly proposalId: string
      readonly revision: number
      readonly digest: string
      readonly generalComment?: string
      readonly sessionId?: string
    },
  ): ReturnReviewResult {
    const existing = this.proposals.getReview({
      ...binding,
      proposalId: args.proposalId,
      revision: args.revision,
    })
    if (!existing) {
      return { ok: false, status: 404, code: 'not_found', message: `Proposal ${args.proposalId}@${args.revision} not found.` }
    }
    if (existing.reviewDigest !== args.digest) {
      return {
        ok: false,
        status: 409,
        code: 'digest_mismatch',
        message: 'Proposal digest mismatch; refresh the review view before deciding.',
      }
    }
    if (existing.state === 'draft') {
      const reqRes = this.proposals.requestReview({
        ...binding,
        proposalId: args.proposalId,
        revision: args.revision,
      })
      if (!reqRes.ok) {
        return { ok: false, status: 400, code: reqRes.kind, message: reqRes.message }
      }
    }

    const openAnnotations = this
      .listAnnotations(binding, args.proposalId, args.revision)
      .filter((a) => a.status === 'open')
    const generalComment = args.generalComment?.trim() ?? ''

    if (openAnnotations.length === 0 && !generalComment) {
      return {
        ok: false,
        status: 400,
        code: 'feedback_required',
        message: 'Please add at least one revision annotation or a general review comment before returning to Spec.',
      }
    }

    const lines: string[] = [
      `请 Spec 角色根据审阅批注修订提案 \`${args.proposalId}@${args.revision}\`（短码 \`${existing.shortCode}\`，标题：${existing.title}）：`,
      `工作区：\`${binding.worktreeRoot}\``,
    ]
    if (generalComment) {
      lines.push('', `### 总体修订意见`, generalComment)
    }
    if (openAnnotations.length > 0) {
      lines.push('', `### 分条批注（共 ${openAnnotations.length} 条）`)
      openAnnotations.forEach((ann, idx) => {
        const anchorParts = [ann.filePath || '整份提案']
        if (ann.hunkIndex !== null) anchorParts.push(`修订块 #${ann.hunkIndex + 1}`)
        if (ann.lineNumber !== null) {
          anchorParts.push(`${ann.lineSide === 'old' ? '旧行' : ann.lineSide === 'new' ? '新行' : '行'} L${ann.lineNumber}`)
        }
        lines.push(`${idx + 1}. **[${anchorParts.join(' · ')}]** ${ann.comment}`)
        if (ann.quote) {
          lines.push(`   > 摘录：\`${ann.quote.replaceAll('\n', ' ').trim()}\``)
        }
      })
    }
    lines.push(
      '',
      '### 后续要求',
      `- 请使用 \`sdd_revise\` 在提案 \`${args.proposalId}\` 上提交新修订版并调用 \`sdd_request_review\` 重新送审。`,
      '- 严禁直接写入受保护的正式规范文件，所有变更需再次进入「审阅」界面供用户审批。',
    )
    const revisionPrompt = lines.join('\n')

    const dec = this.proposals.decide({
      ...binding,
      proposalId: args.proposalId,
      revision: args.revision,
      digest: args.digest,
      decision: 'return',
      comment: revisionPrompt,
      source: {
        kind: 'code_ruler_ui',
        mode: 'return_to_spec',
        annotationCount: openAnnotations.length,
        ...(args.sessionId ? { sessionId: args.sessionId } : {}),
      },
      opId: `ui-ret-${randomUUID()}`,
    })
    if (!dec.ok) {
      return { ok: false, status: 409, code: dec.kind, message: dec.message }
    }

    const now = new Date().toISOString()
    this.storage.inTransaction(() => {
      this.storage
        .stmt(
          `UPDATE review_annotations
           SET status = 'submitted', updated_at = ?
           WHERE project_id = ? AND worktree_id = ? AND proposal_id = ? AND revision = ? AND status = 'open'`,
        )
        .run(now, existing.projectId, existing.worktreeId, args.proposalId, args.revision)
    })

    const refreshed = this.proposals.getReview({
      ...binding,
      proposalId: args.proposalId,
      revision: args.revision,
    })

    return {
      ok: true,
      decision: dec,
      annotationCount: openAnnotations.length,
      revisionPrompt,
      review: refreshed,
      annotations: this.listAnnotations(binding, args.proposalId, args.revision),
    }
  }
}
