import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import {
  computeReviewDigest,
  resolveBindingIds,
  sha256Hex,
  shortDigestCode,
  type FileChangeOp,
} from '../core/digest.ts'
import type { RevisionState, StateDatabase } from '../storage/db.ts'
import { migrateReviewAnnotations, type ReviewAnnotationEdit } from './annotation-revisions.ts'
import { createUnifiedDiff, parseUnifiedDiffHunks, type DiffHunk } from './diff.ts'
import { captureWorktreeSnapshot, validateUtf8TextBytes, type UnsupportedReason } from './snapshot.ts'

export interface ProjectBinding {
  readonly projectRoot: string
  readonly worktreeRoot: string
}

export interface FileChangeInput {
  readonly path: string
  readonly afterText: string | null
}

export interface CreateProposalInput extends ProjectBinding {
  readonly proposalId?: string
  readonly title: string
  readonly rationale: string
  readonly evidenceVersion: string
  readonly changes: readonly FileChangeInput[]
  readonly requestReviewNow?: boolean
}

export interface ReviseProposalInput extends ProjectBinding {
  readonly proposalId: string
  readonly rationale: string
  readonly evidenceVersion: string
  readonly changes: readonly FileChangeInput[]
  readonly requestReviewNow?: boolean
  readonly annotationEdit?: ReviewAnnotationEdit
  readonly approvedHunks?: ReadonlyMap<string, ReadonlySet<number>>
}

export type DecisionChoice = 'approve' | 'return' | 'reject'

export interface DecideInput extends ProjectBinding {
  readonly proposalId: string
  readonly revision: number
  readonly digest: string
  readonly decision: DecisionChoice
  readonly comment?: string
  readonly source: Record<string, unknown>
  readonly opId: string
}

export interface ReviewFileView {
  readonly path: string
  readonly op: FileChangeOp
  readonly beforeExists: boolean
  readonly afterExists: boolean
  readonly beforeSha: string | null
  readonly afterSha: string | null
  readonly beforeText: string | null
  readonly afterText: string | null
  readonly diffPatch: string
  readonly hunks: readonly DiffHunk[]
}

export interface StoredDecisionView {
  readonly decisionId: string
  readonly decision: DecisionChoice
  readonly comment: string
  readonly source: Record<string, unknown>
  readonly opId: string
  readonly decidedAt: string
}

export interface ReviewApplyFileView {
  readonly path: string
  readonly status: string
  readonly detail: string | null
}

export interface ReviewApplyOperationView {
  readonly applyOpId: string
  readonly status: string
  readonly errorMessage: string | null
  readonly files: readonly ReviewApplyFileView[]
}

export interface ReviewView {
  readonly proposalId: string
  readonly revisionId: string
  readonly title: string
  readonly projectId: string
  readonly worktreeId: string
  readonly revision: number
  readonly state: RevisionState
  readonly rationale: string
  readonly evidenceVersion: string
  readonly reviewDigest: string
  readonly shortCode: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly files: readonly ReviewFileView[]
  readonly combinedPatch: string
  readonly decision: StoredDecisionView | null
  readonly applyOperation: ReviewApplyOperationView | null
}

export type ProposalWriteResult =
  | { readonly ok: true; readonly review: ReviewView }
  | {
      readonly ok: false
      readonly kind: 'unsupported_file' | 'invalid_input' | 'not_found'
      readonly message: string
      readonly unsupported?: ReadonlyArray<{ readonly path: string; readonly reason: UnsupportedReason; readonly detail: string }>
    }

export type DecideResult =
  | {
      readonly ok: true
      readonly idempotent: boolean
      readonly decisionId: string
      readonly proposalId: string
      readonly revisionId: string
      readonly revision: number
      readonly state: RevisionState
      readonly reviewDigest: string
    }
  | {
      readonly ok: false
      readonly kind: 'invalid_input' | 'not_found' | 'stale' | 'already_decided' | 'digest_mismatch' | 'op_id_conflict'
      readonly message: string
      readonly currentState?: RevisionState
      readonly expectedDigest?: string
      readonly existingDecision?: StoredDecisionView
    }

export type ResolveShortCodeResult =
  | { readonly ok: true; readonly proposalId: string; readonly revisionId: string; readonly revision: number; readonly reviewDigest: string; readonly state: RevisionState }
  | { readonly ok: false; readonly kind: 'not_found' | 'ambiguous'; readonly message: string }

interface PreparedFileChange {
  readonly path: string
  readonly op: FileChangeOp
  readonly beforeExists: boolean
  readonly afterExists: boolean
  readonly beforeSha: string | null
  readonly afterSha: string | null
  readonly beforeBlob: Buffer | null
  readonly afterBlob: Buffer | null
  readonly diffPatch: string
}

const PROPOSAL_ID_RE = /^[A-Za-z0-9_-]{1,80}$/
const NON_REVISABLE_STATES = new Set<RevisionState>(['approved', 'applying', 'applied', 'rejected'])

function decisionToRevisionState(choice: DecisionChoice): RevisionState {
  if (choice === 'approve') return 'approved'
  if (choice === 'return') return 'returned'
  return 'rejected'
}

function makeScopedRevisionId(projectId: string, worktreeId: string, proposalId: string, revision: number): string {
  return `${projectId.slice(0, 12)}:${worktreeId.slice(0, 12)}:${proposalId}@${revision}`
}

export class ProposalService {
  private readonly storage: StateDatabase

  constructor(storage: StateDatabase) {
    this.storage = storage
  }

  ensureProject(binding: ProjectBinding): { readonly projectId: string; readonly worktreeId: string } {
    const { projectId, worktreeId } = resolveBindingIds(binding)
    const now = new Date().toISOString()

    this.storage.inTransaction(() => {
      this.storage
        .stmt(
          `INSERT INTO projects (project_id, project_root, worktree_id, worktree_root, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id, worktree_id) DO UPDATE SET
             project_root = excluded.project_root,
             worktree_root = excluded.worktree_root,
             updated_at = excluded.updated_at`,
        )
        .run(projectId, binding.projectRoot, worktreeId, binding.worktreeRoot, now, now)
    })

    return { projectId, worktreeId }
  }

  hasProposal(binding: ProjectBinding, proposalId: string): boolean {
    const { projectId, worktreeId } = resolveBindingIds(binding)
    const row = this.storage
      .stmt('SELECT 1 AS found FROM proposals WHERE proposal_id = ? AND project_id = ? AND worktree_id = ?')
      .get(proposalId, projectId, worktreeId) as { found: number } | undefined
    return row !== undefined
  }

  private prepareChanges(
    worktreeRoot: string,
    changes: readonly FileChangeInput[],
  ):
    | { readonly ok: true; readonly prepared: PreparedFileChange[] }
    | {
        readonly ok: false
        readonly kind: 'unsupported_file' | 'invalid_input'
        readonly message: string
        readonly unsupported?: ReadonlyArray<{ readonly path: string; readonly reason: UnsupportedReason; readonly detail: string }>
      } {
    if (!Array.isArray(changes) || changes.length === 0) {
      return { ok: false, kind: 'invalid_input', message: 'At least one file change is required.' }
    }

    let realWorktree: string
    try {
      realWorktree = realpathSync(worktreeRoot)
    } catch {
      return { ok: false, kind: 'invalid_input', message: `Worktree root is missing or not accessible: ${worktreeRoot}` }
    }

    const seenPathsLower = new Set<string>()
    const unsupported: Array<{ path: string; reason: UnsupportedReason; detail: string }> = []
    const prepared: PreparedFileChange[] = []

    for (const change of changes) {
      const snap = captureWorktreeSnapshot(worktreeRoot, change.path, realWorktree)
      if (snap.status === 'unsupported') {
        unsupported.push({ path: snap.path, reason: snap.reason, detail: snap.detail })
        continue
      }
      const lower = snap.path.toLowerCase()
      if (seenPathsLower.has(lower)) {
        return { ok: false, kind: 'invalid_input', message: `Duplicate target path in proposal: ${snap.path}` }
      }
      seenPathsLower.add(lower)

      let afterBlob: Buffer | null = null
      let afterSha: string | null = null
      if (change.afterText !== null) {
        const candidateBytes = Buffer.from(change.afterText, 'utf8')
        const check = validateUtf8TextBytes(candidateBytes)
        if (!check.ok) {
          unsupported.push({ path: snap.path, reason: check.reason, detail: check.detail })
          continue
        }
        afterBlob = candidateBytes
        afterSha = sha256Hex(candidateBytes)
      }

      if (!snap.exists && afterBlob === null) {
        return {
          ok: false,
          kind: 'invalid_input',
          message: `Cannot delete non-existent file: ${snap.path}`,
        }
      }

      const op: FileChangeOp = !snap.exists
        ? 'add'
        : afterBlob === null
          ? 'delete'
          : 'modify'

      const diff = createUnifiedDiff(snap.path, snap.text, change.afterText)

      prepared.push({
        path: snap.path,
        op,
        beforeExists: snap.exists,
        afterExists: afterBlob !== null,
        beforeSha: snap.sha256,
        afterSha,
        beforeBlob: snap.bytes,
        afterBlob,
        diffPatch: diff.patch,
      })
    }

    if (unsupported.length > 0) {
      return {
        ok: false,
        kind: 'unsupported_file',
        message: `Unsupported file(s) in proposal: ${unsupported.map((u) => `${u.path} (${u.reason})`).join(', ')}`,
        unsupported,
      }
    }

    prepared.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

    // Detect intra-proposal file/directory hierarchy conflicts (case-insensitive prefix collision).
    const sortedLower = prepared.map((p) => p.path.toLowerCase()).sort()
    for (let i = 0; i + 1 < sortedLower.length; i += 1) {
      const prefix = sortedLower[i]
      for (let j = i + 1; j < sortedLower.length; j += 1) {
        if (!sortedLower[j].startsWith(`${prefix}/`)) {
          if (!sortedLower[j].startsWith(prefix)) break
          continue
        }
        return {
          ok: false,
          kind: 'invalid_input',
          message: `Conflicting file and directory paths in proposal: ${prefix} and ${sortedLower[j]}`,
        }
      }
    }

    return { ok: true, prepared }
  }

  createProposal(input: CreateProposalInput): ProposalWriteResult {
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    const rationale = typeof input.rationale === 'string' ? input.rationale.trim() : ''
    const evidenceVersion = typeof input.evidenceVersion === 'string' ? input.evidenceVersion.trim() : ''
    if (!title || !rationale || !evidenceVersion) {
      return {
        ok: false,
        kind: 'invalid_input',
        message: 'Proposal title, rationale, and evidenceVersion must be non-empty strings.',
      }
    }

    const proposalId = input.proposalId?.trim() || `SP-${randomUUID().slice(0, 8)}`
    if (!PROPOSAL_ID_RE.test(proposalId)) {
      return {
        ok: false,
        kind: 'invalid_input',
        message: `Invalid proposalId '${proposalId}'. Must match /^[A-Za-z0-9_-]{1,80}$/.`,
      }
    }

    const prep = this.prepareChanges(input.worktreeRoot, input.changes)
    if (!prep.ok) return prep

    const { projectId, worktreeId } = this.ensureProject(input)
    const revision = 1
    const revisionId = makeScopedRevisionId(projectId, worktreeId, proposalId, revision)
    const state: RevisionState = input.requestReviewNow === false ? 'draft' : 'pending_review'
    const now = new Date().toISOString()

    const reviewDigest = computeReviewDigest({
      projectId,
      worktreeId,
      proposalId,
      revision,
      files: prep.prepared.map((f) => ({
        path: f.path,
        op: f.op,
        beforeSha: f.beforeSha,
        afterSha: f.afterSha,
      })),
      rationale: input.rationale,
      evidenceVersion: input.evidenceVersion,
    })
    const shortCode = shortDigestCode(reviewDigest)

    const duplicate = this.storage.inTransaction<boolean>(() => {
      const existing = this.storage
        .stmt('SELECT 1 AS found FROM proposals WHERE project_id = ? AND worktree_id = ? AND proposal_id = ?')
        .get(projectId, worktreeId, proposalId) as { found: number } | undefined
      if (existing) {
        return true
      }

      this.storage
        .stmt(
          `INSERT INTO proposals (proposal_id, project_id, worktree_id, title, current_revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(proposalId, projectId, worktreeId, title, revision, now, now)

      this.insertRevisionRows({
        revisionId,
        proposalId,
        projectId,
        worktreeId,
        revision,
        state,
        rationale: input.rationale,
        evidenceVersion: input.evidenceVersion,
        reviewDigest,
        shortCode,
        now,
        files: prep.prepared,
      })
      return false
    })

    if (duplicate) {
      return {
        ok: false,
        kind: 'invalid_input',
        message: `Proposal ${proposalId} already exists in bound project/worktree.`,
      }
    }

    const review = this.getReview({ projectRoot: input.projectRoot, worktreeRoot: input.worktreeRoot, proposalId, revision })
    if (!review) {
      throw new Error('Failed to load newly created proposal revision.')
    }
    return { ok: true, review }
  }

  reviseProposal(input: ReviseProposalInput): ProposalWriteResult {
    const rationale = typeof input.rationale === 'string' ? input.rationale.trim() : ''
    const evidenceVersion = typeof input.evidenceVersion === 'string' ? input.evidenceVersion.trim() : ''
    if (!rationale || !evidenceVersion) {
      return {
        ok: false,
        kind: 'invalid_input',
        message: 'Proposal rationale and evidenceVersion must be non-empty strings.',
      }
    }

    const prep = this.prepareChanges(input.worktreeRoot, input.changes)
    if (!prep.ok) return prep

    const { projectId, worktreeId } = resolveBindingIds(input)
    const now = new Date().toISOString()

    let createdRevision = 0
    let blockedState: RevisionState | null = null

    const txResult = this.storage.inTransaction<'ok' | 'not_found' | 'blocked_state' | 'annotation_conflict'>(() => {
      const proposal = this.storage
        .stmt(
          `SELECT proposal_id, current_revision FROM proposals
           WHERE proposal_id = ? AND project_id = ? AND worktree_id = ?`,
        )
        .get(input.proposalId, projectId, worktreeId) as
        | { proposal_id: string; current_revision: number }
        | undefined

      if (!proposal) return 'not_found'

      const currentRevRow = this.storage
        .stmt(
          `SELECT state FROM revisions
           WHERE proposal_id = ? AND project_id = ? AND worktree_id = ? AND revision = ?`,
        )
        .get(input.proposalId, projectId, worktreeId, proposal.current_revision) as
        | { state: RevisionState }
        | undefined

      if (currentRevRow && NON_REVISABLE_STATES.has(currentRevRow.state)) {
        blockedState = currentRevRow.state
        return 'blocked_state'
      }

      const hasAnchors = this.storage.stmt(
        `SELECT 1 FROM review_annotations a JOIN review_inline_anchors i USING (annotation_id)
         WHERE a.project_id = ? AND a.worktree_id = ? AND a.proposal_id = ?
           AND a.revision = ? AND a.status = 'open' LIMIT 1`,
      ).get(projectId, worktreeId, input.proposalId, proposal.current_revision)
      const previousReview = input.annotationEdit || hasAnchors
        ? this.getReview({ ...input, revision: proposal.current_revision })
        : null
      if (input.annotationEdit && (
        !previousReview ||
        input.annotationEdit.previousRevision !== previousReview.revision ||
        (previousReview.state !== 'pending_review' && previousReview.state !== 'draft') ||
        prep.prepared.length !== previousReview.files.length ||
        prep.prepared.some((file) => !previousReview.files.some(
          (prior) => prior.path === file.path && prior.beforeSha === file.beforeSha,
        ))
      )) {
        return 'annotation_conflict'
      }

      // Supersede any open pending_review or draft revisions for this proposal in this project/worktree.
      this.storage
        .stmt(
          `UPDATE revisions SET state = 'superseded', updated_at = ?
           WHERE project_id = ? AND worktree_id = ? AND proposal_id = ? AND state IN ('draft', 'pending_review')`,
        )
        .run(now, projectId, worktreeId, input.proposalId)

      createdRevision = proposal.current_revision + 1
      const revisionId = makeScopedRevisionId(projectId, worktreeId, input.proposalId, createdRevision)
      const state: RevisionState = input.requestReviewNow === false ? 'draft' : 'pending_review'
      const reviewDigest = computeReviewDigest({
        projectId,
        worktreeId,
        proposalId: input.proposalId,
        revision: createdRevision,
        files: prep.prepared.map((f) => ({
          path: f.path,
          op: f.op,
          beforeSha: f.beforeSha,
          afterSha: f.afterSha,
        })),
        rationale: input.rationale,
        evidenceVersion: input.evidenceVersion,
      })
      const shortCode = shortDigestCode(reviewDigest)

      this.storage
        .stmt(
          `UPDATE proposals SET current_revision = ?, updated_at = ?
           WHERE project_id = ? AND worktree_id = ? AND proposal_id = ?`,
        )
        .run(createdRevision, now, projectId, worktreeId, input.proposalId)

      this.insertRevisionRows({
        revisionId,
        proposalId: input.proposalId,
        projectId,
        worktreeId,
        revision: createdRevision,
        state,
        rationale: input.rationale,
        evidenceVersion: input.evidenceVersion,
        reviewDigest,
        shortCode,
        now,
        files: prep.prepared,
      })

      if (previousReview) {
        const nextReview = this.getReview({ ...input, revision: createdRevision })
        if (!nextReview) throw new Error('Failed to load revised proposal annotations.')
        migrateReviewAnnotations(this.storage, previousReview, nextReview, input.annotationEdit, input.approvedHunks)
      }

      return 'ok'
    })

    if (txResult === 'not_found') {
      return {
        ok: false,
        kind: 'not_found',
        message: `Proposal ${input.proposalId} not found in bound project/worktree.`,
      }
    }
    if (txResult === 'blocked_state') {
      return {
        ok: false,
        kind: 'invalid_input',
        message: `Cannot revise proposal ${input.proposalId} while current revision is in state '${blockedState}'.`,
      }
    }
    if (txResult === 'annotation_conflict') {
      return {
        ok: false,
        kind: 'invalid_input',
        message: '提案或工作区基线已更新。请在最新提案上重试该批注。',
      }
    }

    const review = this.getReview({
      projectRoot: input.projectRoot,
      worktreeRoot: input.worktreeRoot,
      proposalId: input.proposalId,
      revision: createdRevision,
    })
    if (!review) {
      throw new Error('Failed to load newly revised proposal revision.')
    }
    return { ok: true, review }
  }

  private insertRevisionRows(args: {
    readonly revisionId: string
    readonly proposalId: string
    readonly projectId: string
    readonly worktreeId: string
    readonly revision: number
    readonly state: RevisionState
    readonly rationale: string
    readonly evidenceVersion: string
    readonly reviewDigest: string
    readonly shortCode: string
    readonly now: string
    readonly files: readonly PreparedFileChange[]
  }): void {
    this.storage
      .stmt(
        `INSERT INTO revisions (
          revision_id, proposal_id, project_id, worktree_id, revision, state,
          rationale, evidence_version, review_digest, short_code, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        args.revisionId,
        args.proposalId,
        args.projectId,
        args.worktreeId,
        args.revision,
        args.state,
        args.rationale,
        args.evidenceVersion,
        args.reviewDigest,
        args.shortCode,
        args.now,
        args.now,
      )

    const insertFile = this.storage.stmt(
      `INSERT INTO revision_files (
        revision_id, path, op, before_exists, after_exists,
        before_sha, after_sha, before_blob, after_blob, diff_patch
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const f of args.files) {
      insertFile.run(
        args.revisionId,
        f.path,
        f.op,
        f.beforeExists ? 1 : 0,
        f.afterExists ? 1 : 0,
        f.beforeSha,
        f.afterSha,
        f.beforeBlob,
        f.afterBlob,
        f.diffPatch,
      )
    }
  }

  requestReview(input: ProjectBinding & {
    readonly proposalId: string
    readonly revision?: number
    readonly reviewSessionId?: string
  }):
    | { readonly ok: true; readonly review: ReviewView }
    | { readonly ok: false; readonly kind: 'not_found' | 'invalid_state'; readonly message: string } {
    const { projectId, worktreeId } = resolveBindingIds(input)
    const now = new Date().toISOString()

    let targetRevision = input.revision
    const outcome = this.storage.inTransaction<'ok' | 'not_found' | 'invalid_state'>(() => {
      const proposal = this.storage
        .stmt(
          `SELECT current_revision FROM proposals
           WHERE proposal_id = ? AND project_id = ? AND worktree_id = ?`,
        )
        .get(input.proposalId, projectId, worktreeId) as { current_revision: number } | undefined
      if (!proposal) return 'not_found'

      targetRevision = targetRevision ?? proposal.current_revision
      const rev = this.storage
        .stmt(
          `SELECT revision_id, state FROM revisions
           WHERE proposal_id = ? AND revision = ? AND project_id = ? AND worktree_id = ?`,
        )
        .get(input.proposalId, targetRevision, projectId, worktreeId) as
        | { revision_id: string; state: RevisionState }
        | undefined
      if (!rev) return 'not_found'
      if (rev.state !== 'draft' && rev.state !== 'pending_review') return 'invalid_state'

      if (rev.state === 'draft') {
        this.storage
          .stmt(`UPDATE revisions SET state = 'pending_review', updated_at = ? WHERE revision_id = ?`)
          .run(now, rev.revision_id)
        if (input.reviewSessionId && targetRevision === proposal.current_revision) {
          this.storage.stmt(
            `INSERT INTO proposal_review_sessions (project_id, worktree_id, proposal_id, session_id)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(project_id, worktree_id, proposal_id) DO UPDATE SET session_id = excluded.session_id`,
          ).run(projectId, worktreeId, input.proposalId, input.reviewSessionId)
        }
      }
      return 'ok'
    })

    if (outcome === 'not_found') {
      return { ok: false, kind: 'not_found', message: 'Proposal revision not found.' }
    }
    if (outcome === 'invalid_state') {
      return { ok: false, kind: 'invalid_state', message: 'Only draft revisions can enter review.' }
    }

    const review = this.getReview({
      projectRoot: input.projectRoot,
      worktreeRoot: input.worktreeRoot,
      proposalId: input.proposalId,
      revision: targetRevision,
    })
    return { ok: true, review: review! }
  }

  countPendingReviewsForSession(sessionId: string): number {
    const row = this.storage.stmt(
      `SELECT COUNT(*) AS count
       FROM proposal_review_sessions s
       JOIN proposals p USING (project_id, worktree_id, proposal_id)
       JOIN revisions r USING (project_id, worktree_id, proposal_id)
       WHERE s.session_id = ? AND r.revision = p.current_revision AND r.state = 'pending_review'`,
    ).get(sessionId) as { count: number }
    return row.count
  }

  getReviewChangeToken(input: ProjectBinding & {
    readonly proposalId?: string
    readonly revision?: number
  }): string {
    const { projectId, worktreeId } = resolveBindingIds(input)
    const proposalId = input.proposalId ?? null
    const revision = input.revision ?? null
    const proposals = this.storage.stmt(
      `SELECT p.proposal_id, p.title, p.current_revision, p.created_at, p.updated_at,
              r.revision_id, r.state, r.review_digest, r.updated_at AS revision_updated_at
       FROM proposals p
       JOIN revisions r
         ON r.project_id = p.project_id AND r.worktree_id = p.worktree_id
        AND r.proposal_id = p.proposal_id AND r.revision = p.current_revision
       WHERE p.project_id = ? AND p.worktree_id = ?
       ORDER BY p.proposal_id`,
    ).all(projectId, worktreeId)
    const requestedRevisions = revision === null ? [] : this.storage.stmt(
      `SELECT revision_id, state, review_digest, updated_at
       FROM revisions
       WHERE project_id = ? AND worktree_id = ? AND revision = ?
         AND (? IS NULL OR proposal_id = ?)
       ORDER BY proposal_id`,
    ).all(projectId, worktreeId, revision, proposalId, proposalId)
    const annotations = this.storage.stmt(
      `SELECT a.annotation_id, a.revision, a.status, a.updated_at, a.comment, i.kind, i.phase, i.error
       FROM review_annotations a
       JOIN proposals p USING (project_id, worktree_id, proposal_id)
       LEFT JOIN review_inline_anchors i USING (annotation_id)
       WHERE a.project_id = ? AND a.worktree_id = ? AND a.revision = COALESCE(?, p.current_revision)
       ORDER BY a.rowid`,
    ).all(projectId, worktreeId, revision)
    return sha256Hex(JSON.stringify({ projectId, worktreeId, proposalId, revision, proposals, requestedRevisions, annotations }))
  }

  getReview(input: ProjectBinding & { readonly proposalId: string; readonly revision?: number }): ReviewView | null {
    const { projectId, worktreeId } = resolveBindingIds(input)

    const proposal = this.storage
      .stmt(
        `SELECT proposal_id, title, current_revision FROM proposals
         WHERE proposal_id = ? AND project_id = ? AND worktree_id = ?`,
      )
      .get(input.proposalId, projectId, worktreeId) as
      | { proposal_id: string; title: string; current_revision: number }
      | undefined
    if (!proposal) return null

    const targetRev = input.revision ?? proposal.current_revision
    const rev = this.storage
      .stmt(
        `SELECT revision_id, revision, state, rationale, evidence_version, review_digest, short_code, created_at, updated_at
         FROM revisions
         WHERE proposal_id = ? AND revision = ? AND project_id = ? AND worktree_id = ?`,
      )
      .get(input.proposalId, targetRev, projectId, worktreeId) as
      | {
          revision_id: string
          revision: number
          state: RevisionState
          rationale: string
          evidence_version: string
          review_digest: string
          short_code: string
          created_at: string
          updated_at: string
        }
      | undefined
    if (!rev) return null

    const fileRows = this.storage
      .stmt(
        `SELECT path, op, before_exists, after_exists, before_sha, after_sha, before_blob, after_blob, diff_patch
         FROM revision_files WHERE revision_id = ? ORDER BY path ASC`,
      )
      .all(rev.revision_id) as Array<{
      path: string
      op: FileChangeOp
      before_exists: number
      after_exists: number
      before_sha: string | null
      after_sha: string | null
      before_blob: Uint8Array | null
      after_blob: Uint8Array | null
      diff_patch: string
    }>

    const files: ReviewFileView[] = fileRows.map((row) => {
      const beforeText = row.before_blob ? Buffer.from(row.before_blob).toString('utf8') : null
      const afterText = row.after_blob ? Buffer.from(row.after_blob).toString('utf8') : null
      return {
        path: row.path,
        op: row.op,
        beforeExists: row.before_exists === 1,
        afterExists: row.after_exists === 1,
        beforeSha: row.before_sha,
        afterSha: row.after_sha,
        beforeText,
        afterText,
        diffPatch: row.diff_patch,
        hunks: parseUnifiedDiffHunks(row.diff_patch),
      }
    })

    const decRow = this.storage
      .stmt(
        `SELECT decision_id, decision, comment, source_json, op_id, decided_at
         FROM decisions WHERE revision_id = ?`,
      )
      .get(rev.revision_id) as
      | {
          decision_id: string
          decision: DecisionChoice
          comment: string
          source_json: string
          op_id: string
          decided_at: string
        }
      | undefined

    let applyOperation: ReviewApplyOperationView | null = null
    if (decRow) {
      const appRow = this.storage
        .stmt(
          `SELECT apply_op_id, status, error_message
           FROM apply_operations WHERE decision_id = ?`,
        )
        .get(decRow.decision_id) as
        | { apply_op_id: string; status: string; error_message: string | null }
        | undefined
      if (appRow) {
        const appFiles = this.storage
          .stmt(
            `SELECT path, status, detail
             FROM apply_files WHERE apply_op_id = ? ORDER BY id ASC`,
          )
          .all(appRow.apply_op_id) as Array<{ path: string; status: string; detail: string | null }>
        applyOperation = {
          applyOpId: appRow.apply_op_id,
          status: appRow.status,
          errorMessage: appRow.error_message,
          files: appFiles.map((af) => ({
            path: af.path,
            status: af.status,
            detail: af.detail,
          })),
        }
      }
    }

    return {
      proposalId: proposal.proposal_id,
      revisionId: rev.revision_id,
      title: proposal.title,
      projectId,
      worktreeId,
      revision: rev.revision,
      state: rev.state,
      rationale: rev.rationale,
      evidenceVersion: rev.evidence_version,
      reviewDigest: rev.review_digest,
      shortCode: rev.short_code,
      createdAt: rev.created_at,
      updatedAt: rev.updated_at,
      files,
      combinedPatch: files.map((f) => f.diffPatch).join(''),
      decision: decRow
        ? {
            decisionId: decRow.decision_id,
            decision: decRow.decision,
            comment: decRow.comment,
            source: JSON.parse(decRow.source_json) as Record<string, unknown>,
            opId: decRow.op_id,
            decidedAt: decRow.decided_at,
          }
        : null,
      applyOperation,
    }
  }

  listProposals(binding: ProjectBinding, order: 'creation' | 'recent' = 'creation'): Array<{
    readonly proposalId: string
    readonly title: string
    readonly currentRevision: number
    readonly state: RevisionState
    readonly reviewDigest: string
    readonly shortCode: string
  }> {
    const { projectId, worktreeId } = resolveBindingIds(binding)
    const orderBy = order === 'recent' ? 'p.updated_at DESC, p.created_at DESC, p.rowid DESC' : 'p.created_at ASC'
    const rows = this.storage
      .stmt(
        `SELECT p.proposal_id, p.title, p.current_revision, r.state, r.review_digest, r.short_code
         FROM proposals p
         JOIN revisions r
           ON r.project_id = p.project_id
          AND r.worktree_id = p.worktree_id
          AND r.proposal_id = p.proposal_id
          AND r.revision = p.current_revision
         WHERE p.project_id = ? AND p.worktree_id = ?
         ORDER BY ${orderBy}`,
      )
      .all(projectId, worktreeId) as Array<{
      proposal_id: string
      title: string
      current_revision: number
      state: RevisionState
      review_digest: string
      short_code: string
    }>

    return rows.map((r) => ({
      proposalId: r.proposal_id,
      title: r.title,
      currentRevision: r.current_revision,
      state: r.state,
      reviewDigest: r.review_digest,
      shortCode: r.short_code,
    }))
  }

  resolveShortCode(binding: ProjectBinding & { readonly prefix: string }): ResolveShortCodeResult {
    const normalized = inputPrefixNormalize(binding.prefix)
    if (!normalized || normalized.length < 8) {
      return {
        ok: false,
        kind: 'ambiguous',
        message: 'Short code prefix must be at least 8 hexadecimal characters.',
      }
    }

    const { projectId, worktreeId } = resolveBindingIds(binding)
    const short8 = normalized.slice(0, 8)

    const matches = this.storage
      .stmt(
        `SELECT proposal_id, revision_id, revision, review_digest, state
         FROM revisions
         WHERE project_id = ? AND worktree_id = ? AND short_code = ? AND review_digest LIKE ?`,
      )
      .all(projectId, worktreeId, short8, `${normalized}%`) as Array<{
      proposal_id: string
      revision_id: string
      revision: number
      review_digest: string
      state: RevisionState
    }>

    if (matches.length === 0) {
      return { ok: false, kind: 'not_found', message: `No revision matches digest prefix ${normalized}.` }
    }
    if (matches.length > 1) {
      return {
        ok: false,
        kind: 'ambiguous',
        message: `Digest prefix ${normalized} matches ${matches.length} revisions; supply full digest.`,
      }
    }

    const m = matches[0]
    return {
      ok: true,
      proposalId: m.proposal_id,
      revisionId: m.revision_id,
      revision: m.revision,
      reviewDigest: m.review_digest,
      state: m.state,
    }
  }

  decide(input: DecideInput): DecideResult {
    if (!input.opId || typeof input.opId !== 'string' || !input.opId.trim()) {
      return { ok: false, kind: 'invalid_input', message: 'opId must be a non-empty string.' }
    }
    if (
      typeof input.source !== 'object' ||
      input.source === null ||
      Array.isArray(input.source) ||
      Object.keys(input.source).length === 0
    ) {
      return { ok: false, kind: 'invalid_input', message: 'source must be a non-empty object.' }
    }
    if (!input.digest || typeof input.digest !== 'string') {
      return { ok: false, kind: 'invalid_input', message: 'Full reviewDigest is required.' }
    }

    const { projectId, worktreeId } = resolveBindingIds(input)
    const now = new Date().toISOString()

    return this.storage.inTransaction<DecideResult>(() => {
      // 1. Idempotency check by opId (must match all 6 binding fields).
      const existingByOp = this.storage
        .stmt(
          `SELECT d.decision_id, d.project_id, d.worktree_id, d.proposal_id, d.revision_id,
                  d.revision, d.review_digest, d.decision, r.state
           FROM decisions d
           JOIN revisions r ON r.revision_id = d.revision_id
           WHERE d.op_id = ?`,
        )
        .get(input.opId) as
        | {
            decision_id: string
            project_id: string
            worktree_id: string
            proposal_id: string
            revision_id: string
            revision: number
            review_digest: string
            decision: DecisionChoice
            state: RevisionState
          }
        | undefined

      if (existingByOp) {
        const sameBinding =
          existingByOp.project_id === projectId &&
          existingByOp.worktree_id === worktreeId &&
          existingByOp.proposal_id === input.proposalId &&
          existingByOp.revision === input.revision &&
          existingByOp.review_digest === input.digest &&
          existingByOp.decision === input.decision

        if (!sameBinding) {
          return {
            ok: false,
            kind: 'op_id_conflict',
            message: `opId '${input.opId}' was already used with a different proposal, project/worktree, revision, digest, or decision.`,
          }
        }

        return {
          ok: true,
          idempotent: true,
          decisionId: existingByOp.decision_id,
          proposalId: existingByOp.proposal_id,
          revisionId: existingByOp.revision_id,
          revision: existingByOp.revision,
          state: existingByOp.state,
          reviewDigest: existingByOp.review_digest,
        }
      }

      // 2. Locate revision scoped by project & worktree.
      const rev = this.storage
        .stmt(
          `SELECT revision_id, state, review_digest
           FROM revisions
           WHERE proposal_id = ? AND revision = ? AND project_id = ? AND worktree_id = ?`,
        )
        .get(input.proposalId, input.revision, projectId, worktreeId) as
        | { revision_id: string; state: RevisionState; review_digest: string }
        | undefined

      if (!rev) {
        return {
          ok: false,
          kind: 'not_found',
          message: `Revision ${input.proposalId}@${input.revision} not found in bound project/worktree.`,
        }
      }

      // 3. Ensure revision is still pending_review.
      if (rev.state !== 'pending_review') {
        const existingDec = this.storage
          .stmt(
            `SELECT decision_id, decision, comment, source_json, op_id, decided_at
             FROM decisions WHERE revision_id = ?`,
          )
          .get(rev.revision_id) as
          | {
              decision_id: string
              decision: DecisionChoice
              comment: string
              source_json: string
              op_id: string
              decided_at: string
            }
          | undefined

        if (existingDec) {
          return {
            ok: false,
            kind: 'already_decided',
            message: `Revision ${input.proposalId}@${input.revision} already decided (${rev.state}).`,
            currentState: rev.state,
            existingDecision: {
              decisionId: existingDec.decision_id,
              decision: existingDec.decision,
              comment: existingDec.comment,
              source: JSON.parse(existingDec.source_json) as Record<string, unknown>,
              opId: existingDec.op_id,
              decidedAt: existingDec.decided_at,
            },
          }
        }

        return {
          ok: false,
          kind: 'stale',
          message: `Revision ${input.proposalId}@${input.revision} is in state '${rev.state}' and cannot be decided.`,
          currentState: rev.state,
        }
      }

      // 4. Full digest verification.
      if (input.digest !== rev.review_digest) {
        return {
          ok: false,
          kind: 'digest_mismatch',
          message: 'Provided reviewDigest does not match stored revision digest.',
          expectedDigest: rev.review_digest,
        }
      }

      // 5. Commit decision & update revision state atomically.
      const decisionId = `DEC-${randomUUID().slice(0, 12)}`
      const nextState = decisionToRevisionState(input.decision)

      this.storage
        .stmt(
          `INSERT INTO decisions (
            decision_id, proposal_id, revision_id, revision, project_id, worktree_id,
            review_digest, decision, comment, source_json, op_id, decided_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          decisionId,
          input.proposalId,
          rev.revision_id,
          input.revision,
          projectId,
          worktreeId,
          rev.review_digest,
          input.decision,
          input.comment ?? '',
          JSON.stringify(input.source),
          input.opId,
          now,
        )

      const updated = this.storage
        .stmt(
          `UPDATE revisions SET state = ?, updated_at = ?
           WHERE revision_id = ? AND state = 'pending_review'`,
        )
        .run(nextState, now, rev.revision_id)

      if (updated.changes !== 1) {
        throw new Error('Concurrent revision state modification prevented decision commit.')
      }

      return {
        ok: true,
        idempotent: false,
        decisionId,
        proposalId: input.proposalId,
        revisionId: rev.revision_id,
        revision: input.revision,
        state: nextState,
        reviewDigest: rev.review_digest,
      }
    })
  }
}

function inputPrefixNormalize(prefix: string): string | null {
  const trimmed = prefix.trim().toLowerCase()
  if (!/^[0-9a-f]+$/.test(trimmed)) return null
  return trimmed
}
