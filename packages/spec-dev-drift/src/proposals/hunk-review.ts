import { randomUUID } from 'node:crypto'
import type { StateDatabase, RevisionState } from '../storage/db.ts'
import { ApplyService, type ApplyResult } from './apply.ts'
import { isWellFormedReviewText, normalizeReviewText, reviewTextLine } from './annotation-range.ts'
import { countUnifiedDiffHunks, splitLinesRaw } from './diff.ts'
import {
  ProposalService,
  type DecideResult,
  type FileChangeInput,
  type ProjectBinding,
  type ReviewFileView,
  type ReviewView,
} from './service.ts'

export type AnnotationLineSide = 'old' | 'new' | 'context'
export type AnnotationStatus = 'open' | 'queued' | 'processing' | 'submitted' | 'resolved'
export type AnnotationKind = 'mark' | 'note' | 'question'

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
  readonly endLineNumber: number | null
  readonly startOffset: number | null
  readonly endOffset: number | null
  readonly focusStartOffset: number | null
  readonly focusEndOffset: number | null
  readonly focusQuote: string | null
  readonly focusLineNumber: number | null
  readonly focusEndLineNumber: number | null
  readonly kind: AnnotationKind
  readonly colorIndex: number | null
  readonly unmatched: boolean
  readonly error: string | null
  readonly quote: string | null
  readonly comment: string
  readonly status: AnnotationStatus
  readonly createdAt: string
  readonly updatedAt: string
}

export function annotationReference(annotation: ReviewAnnotation, options?: { readonly focus: boolean }): string {
  const path = annotation.filePath
    ? `/${annotation.filePath.split('/').map(encodeURIComponent).join('/')}`
    : ''
  const startLine = (options?.focus ? annotation.focusLineNumber : null) ?? annotation.lineNumber
  const endLine = (options?.focus ? annotation.focusEndLineNumber : null) ?? annotation.endLineNumber
  const end = endLine && endLine !== startLine
    ? `-L${endLine}`
    : ''
  const line = startLine ? `#L${startLine}${end}` : ''
  return `coderuler://${annotation.proposalId}@${annotation.revision}${path}${line}`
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
    endLineNumber: typeof row.end_line_number === 'number' ? row.end_line_number : null,
    startOffset: typeof row.start_offset === 'number' ? row.start_offset : null,
    endOffset: typeof row.end_offset === 'number' ? row.end_offset : null,
    focusStartOffset: typeof row.focus_start_offset === 'number' ? row.focus_start_offset : null,
    focusEndOffset: typeof row.focus_end_offset === 'number' ? row.focus_end_offset : null,
    focusQuote: typeof row.focus_quote === 'string' ? row.focus_quote : null,
    focusLineNumber: typeof row.focus_line_number === 'number' ? row.focus_line_number : null,
    focusEndLineNumber: typeof row.focus_end_line_number === 'number' ? row.focus_end_line_number : null,
    kind: (row.kind ?? 'note') as AnnotationKind,
    colorIndex: typeof row.color_index === 'number' ? row.color_index : null,
    unmatched: row.unmatched === 1,
    error: typeof row.error === 'string' ? row.error : null,
    quote: typeof row.quote === 'string' ? row.quote : null,
    comment: String(row.comment),
    status: (row.status === 'open' ? row.phase ?? 'open' : row.status) as AnnotationStatus,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  }
}

const SELECT_ANNOTATION = `SELECT a.*, i.kind, i.color_index, i.start_offset, i.end_offset, i.end_line_number,
                                  i.focus_start_offset, i.focus_end_offset, i.focus_quote,
                                  i.focus_line_number, i.focus_end_line_number,
                                  i.unmatched, i.phase, i.error
                           FROM review_annotations a
                           LEFT JOIN review_inline_anchors i USING (annotation_id)`

export function nextAnnotationColor(db: StateDatabase, projectId: string, worktreeId: string, proposalId: string): number {
  const row = db.stmt(
    `SELECT COALESCE(MAX(i.color_index) + 1, 0) AS color_index
     FROM review_inline_anchors i JOIN review_annotations a USING (annotation_id)
     WHERE a.project_id = ? AND a.worktree_id = ? AND a.proposal_id = ?`,
  ).get(projectId, worktreeId, proposalId) as { color_index: number }
  return row.color_index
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

    const countRows = this.storage
      .stmt(
        `SELECT proposal_id, revision, COUNT(*) AS cnt
         FROM review_annotations
         WHERE project_id = ? AND worktree_id = ? AND status = 'open'
         GROUP BY proposal_id, revision`,
      )
      .all(projectId, worktreeId) as Array<{ proposal_id: string; revision: number; cnt: number }>
    const openCountByRev = new Map<string, number>()
    for (const cr of countRows) {
      openCountByRev.set(`${cr.proposal_id}@${cr.revision}`, Number(cr.cnt))
    }

    // Batch-fetch only diff_patch for current revisions (no before_blob/after_blob I/O or full diff parse).
    const fileRows = this.storage
      .stmt(
        `SELECT rf.revision_id, rf.diff_patch
         FROM revision_files rf
         JOIN revisions r ON r.revision_id = rf.revision_id
         JOIN proposals p
           ON p.project_id = r.project_id
          AND p.worktree_id = r.worktree_id
          AND p.proposal_id = r.proposal_id
          AND p.current_revision = r.revision
         WHERE p.project_id = ? AND p.worktree_id = ?`,
      )
      .all(projectId, worktreeId) as Array<{ revision_id: string; diff_patch: string }>
    const statsByRevId = new Map<string, { fileCount: number; hunkCount: number }>()
    for (const fr of fileRows) {
      const cur = statsByRevId.get(fr.revision_id) ?? { fileCount: 0, hunkCount: 0 }
      cur.fileCount += 1
      cur.hunkCount += Math.max(1, countUnifiedDiffHunks(fr.diff_patch))
      statsByRevId.set(fr.revision_id, cur)
    }

    return rows.map((row) => {
      const stats = statsByRevId.get(row.revision_id)
      return {
        proposalId: row.proposal_id,
        title: row.title,
        currentRevision: row.current_revision,
        state: row.state,
        reviewDigest: row.review_digest,
        shortCode: row.short_code,
        fileCount: stats?.fileCount ?? 0,
        hunkCount: stats?.hunkCount ?? 0,
        openAnnotationCount: openCountByRev.get(`${row.proposal_id}@${row.current_revision}`) ?? 0,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    })
  }

  listAnnotations(binding: ProjectBinding, proposalId: string, revision: number): ReviewAnnotation[] {
    const { projectId, worktreeId } = this.proposals.ensureProject(binding)
    const rows = this.storage
      .stmt(
        `${SELECT_ANNOTATION}
         WHERE a.project_id = ? AND a.worktree_id = ? AND a.proposal_id = ? AND a.revision = ?
         ORDER BY a.rowid ASC`,
      )
      .all(projectId, worktreeId, proposalId, revision) as Array<Record<string, unknown>>
    return rows.map(mapAnnotationRow)
  }

  getAnnotation(binding: ProjectBinding, annotationId: string): ReviewAnnotation | null {
    const { projectId, worktreeId } = this.proposals.ensureProject(binding)
    const row = this.storage.stmt(
      `${SELECT_ANNOTATION} WHERE a.annotation_id = ? AND a.project_id = ? AND a.worktree_id = ?`,
    ).get(annotationId, projectId, worktreeId) as Record<string, unknown> | undefined
    return row ? mapAnnotationRow(row) : null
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
      readonly endLineNumber?: number | null
      readonly startOffset?: number | null
      readonly endOffset?: number | null
      readonly focusStartOffset?: number | null
      readonly focusEndOffset?: number | null
      readonly kind?: AnnotationKind
      readonly quote?: string | null
      readonly comment: string
    },
  ): ReviewAnnotation {
    const comment = input.comment.trim()
    if (!comment && !input.kind) {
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
    let lineNumber =
      typeof input.lineNumber === 'number' && Number.isInteger(input.lineNumber) && input.lineNumber > 0
        ? input.lineNumber
        : null
    let quote = typeof input.quote === 'string' && input.quote.length > 0 ? input.quote.slice(0, 400) : null
    let endLineNumber: number | null = null
    let focusQuote: string | null = null
    let focusLineNumber: number | null = null
    let focusEndLineNumber: number | null = null
    if (input.kind) {
      const review = this.proposals.getReview({ ...binding, proposalId: input.proposalId })
      const file = review?.files.find((item) => item.path === input.filePath)
      const source = lineSide === 'old' ? file?.beforeText : file?.afterText
      const start = input.startOffset
      const end = input.endOffset
      if (review?.revision !== input.revision || source == null || (lineSide !== 'old' && lineSide !== 'new') ||
          typeof start !== 'number' || typeof end !== 'number' || !Number.isInteger(start) || !Number.isInteger(end) ||
          start < 0 || end <= start || end - start > 16_000) {
        throw new Error('标记范围已失效，请在当前提案中重新选择。')
      }
      const text = normalizeReviewText(source)
      const selected = text.slice(start, end)
      if (end > text.length || !selected.trim() || !isWellFormedReviewText(selected) || (input.quote && input.quote !== selected)) {
        throw new Error('选中文字和当前提案不一致，请重新选择。')
      }
      quote = selected
      lineNumber = reviewTextLine(text, start)
      endLineNumber = reviewTextLine(text, end - 1)
      if (input.kind === 'question' && (input.focusStartOffset != null || input.focusEndOffset != null)) {
        const focusStart = input.focusStartOffset
        const focusEnd = input.focusEndOffset
        if (typeof focusStart !== 'number' || typeof focusEnd !== 'number' ||
          !Number.isInteger(focusStart) || !Number.isInteger(focusEnd) ||
          focusStart < start || focusEnd > end || focusEnd <= focusStart) {
          throw new Error('提问所选文字已变化，请重新选择。')
        }
        focusQuote = text.slice(focusStart, focusEnd)
        if (!focusQuote.trim() || !isWellFormedReviewText(focusQuote)) {
          throw new Error('请选择要提问的文字。')
        }
        focusLineNumber = reviewTextLine(text, focusStart)
        focusEndLineNumber = reviewTextLine(text, focusEnd - 1)
      }
    }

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
      if (input.kind) {
        const colorIndex = nextAnnotationColor(this.storage, projectId, worktreeId, input.proposalId)
        this.storage.stmt(
          `INSERT INTO review_inline_anchors (
             annotation_id, kind, color_index, start_offset, end_offset, end_line_number,
             focus_start_offset, focus_end_offset, focus_quote, focus_line_number, focus_end_line_number
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          annotationId, input.kind, colorIndex, input.startOffset ?? null, input.endOffset ?? null, endLineNumber,
          focusQuote === null ? null : input.focusStartOffset ?? null,
          focusQuote === null ? null : input.focusEndOffset ?? null,
          focusQuote, focusLineNumber, focusEndLineNumber,
        )
      }
    })

    return this.getAnnotation(binding, annotationId)!
  }

  updateAnnotation(annotationId: string, comment: string, kind?: AnnotationKind): ReviewAnnotation | null {
    const trimmed = comment.trim()
    const now = new Date().toISOString()
    return this.storage.inTransaction(() => {
      const existing = this.storage.stmt(`${SELECT_ANNOTATION} WHERE a.annotation_id = ?`)
        .get(annotationId) as Record<string, unknown> | undefined
      if (!existing || existing.phase || existing.status !== 'open' || (!existing.kind && !trimmed)) return null
      this.storage.stmt(`UPDATE review_annotations SET comment = ?, updated_at = ? WHERE annotation_id = ?`)
        .run(trimmed, now, annotationId)
      this.storage.stmt(
        `UPDATE review_inline_anchors SET kind = COALESCE(?, kind), error = NULL WHERE annotation_id = ?`,
      ).run(kind ?? null, annotationId)
      const row = this.storage.stmt(`${SELECT_ANNOTATION} WHERE a.annotation_id = ?`)
        .get(annotationId) as Record<string, unknown>
      return mapAnnotationRow(row)
    })
  }

  deleteAnnotation(annotationId: string): boolean {
    const res = this.storage.inTransaction(() => {
      return this.storage.stmt(
        `DELETE FROM review_annotations WHERE annotation_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM review_inline_anchors i WHERE i.annotation_id = review_annotations.annotation_id
             AND i.phase IS NOT NULL
         )`,
      ).run(annotationId)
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
        approvedHunks: selectedByPath,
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
      readonly feedbackInConversation?: boolean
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
      .filter((a) => a.status === 'open' && a.kind !== 'mark' && !!a.comment.trim())
    const generalComment = args.generalComment?.trim() ?? ''

    if (openAnnotations.length === 0 && !generalComment && !args.feedbackInConversation) {
      return {
        ok: false,
        status: 400,
        code: 'feedback_required',
        message: 'Please add at least one revision annotation or a general review comment before returning to Spec.',
      }
    }

    const feedbackSource = args.feedbackInConversation ? '当前会话中的用户意见及已有审阅批注' : '审阅批注'
    const lines: string[] = [
      `请 Spec 角色根据${feedbackSource}修订提案 \`${args.proposalId}@${args.revision}\`（短码 \`${existing.shortCode}\`，标题：${existing.title}）：`,
      `工作区：\`${binding.worktreeRoot}\``,
    ]
    if (args.feedbackInConversation && openAnnotations.length === 0 && !generalComment) {
      lines.push('若当前会话尚无针对本提案的修改意见，先等待用户补充再修订。')
    }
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
      const submit = this.storage.stmt(
        "UPDATE review_annotations SET status = 'submitted', updated_at = ? WHERE annotation_id = ? AND status = 'open'",
      )
      for (const annotation of openAnnotations) submit.run(now, annotation.annotationId)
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
