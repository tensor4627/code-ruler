import { randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { sha256Hex, type FileChangeOp } from '../core/digest.ts'
import type { RevisionState, StateDatabase } from '../storage/db.ts'
import { resolveSafeWorktreePath } from './snapshot.ts'

export interface ApplyHooks {
  readonly afterDecisionCommitted?: () => void
  readonly afterFileWritten?: (index: number) => void
  readonly renameImpl?: (from: string, to: string) => void
}

export type ApplyResult =
  | {
      readonly ok: true
      readonly kind: 'applied'
      readonly applyOpId: string
      readonly decisionId: string
      readonly revisionId: string
      readonly verifiedDoneCount: number
      readonly filesWrittenCount: number
    }
  | {
      readonly ok: false
      readonly kind: 'not_found' | 'not_approved' | 'baseline_changed' | 'conflict'
      readonly message: string
      readonly applyOpId?: string
      readonly changedFiles?: readonly string[]
      readonly conflictPath?: string
    }

interface DiskCheckResult {
  readonly kind: 'before' | 'after' | 'third' | 'unsupported'
  readonly absPath?: string
  readonly reason?: string
}

const EMPTY_BUFFER = Buffer.alloc(0)
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4))

function sleepSyncMs(ms: number): void {
  if (ms > 0) {
    Atomics.wait(SLEEP_CELL, 0, 0, ms)
  }
}

function resolveWorktreeOnce(worktreeRoot: string): string | undefined {
  try {
    return realpathSync(worktreeRoot)
  } catch {
    return undefined
  }
}

function inspectDiskTarget(
  worktreeRoot: string,
  relPath: string,
  beforeSha: string | null,
  afterSha: string | null,
  preResolvedWorktree?: string,
): DiskCheckResult {
  const safe = resolveSafeWorktreePath(worktreeRoot, relPath, preResolvedWorktree)
  if (!safe.ok) {
    return { kind: 'unsupported', reason: safe.detail }
  }

  let st
  try {
    st = lstatSync(safe.absPath)
  } catch (err: unknown) {
    const code = (err as { code?: string }).code
    if (code === 'ENOENT') {
      if (afterSha === null) return { kind: 'after', absPath: safe.absPath }
      if (beforeSha === null) return { kind: 'before', absPath: safe.absPath }
      return { kind: 'third', absPath: safe.absPath, reason: 'File is absent on disk.' }
    }
    if (code === 'ENOTDIR') {
      return { kind: 'unsupported', absPath: safe.absPath, reason: 'Parent segment is not a directory.' }
    }
    throw err
  }

  if (st.isSymbolicLink() || !st.isFile()) {
    return { kind: 'unsupported', absPath: safe.absPath, reason: 'Target is symlink or non-regular file.' }
  }

  const diskSha = sha256Hex(readFileSync(safe.absPath))
  if (afterSha !== null && diskSha === afterSha) {
    return { kind: 'after', absPath: safe.absPath }
  }
  if (beforeSha !== null && diskSha === beforeSha) {
    return { kind: 'before', absPath: safe.absPath }
  }
  return { kind: 'third', absPath: safe.absPath, reason: `Unexpected disk SHA-256 ${diskSha}.` }
}

export function renameWithRetry(
  from: string,
  to: string,
  renameImpl: (src: string, dest: string) => void = renameSync,
  backoffMs: readonly number[] = [10, 25, 50],
): void {
  const retryCodes = new Set(['EPERM', 'EBUSY', 'EACCES'])
  let lastErr: unknown
  const maxAttempts = backoffMs.length + 1
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      renameImpl(from, to)
      return
    } catch (err: unknown) {
      lastErr = err
      const code = (err as { code?: string }).code
      if (!code || !retryCodes.has(code) || attempt === maxAttempts - 1) {
        throw err
      }
      sleepSyncMs(backoffMs[attempt] ?? 0)
    }
  }
  throw lastErr
}

function writeAtomicTempAndReplace(
  absPath: string,
  content: Uint8Array,
  renameImpl?: (src: string, dest: string) => void,
): void {
  mkdirSync(dirname(absPath), { recursive: true })
  const tmpPath = `${absPath}.sdd-tmp-${process.pid}-${randomUUID().slice(0, 8)}`
  const fd = openSync(tmpPath, 'wx')
  try {
    let offset = 0
    while (offset < content.length) {
      offset += writeSync(fd, content, offset, content.length - offset)
    }
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  try {
    renameWithRetry(tmpPath, absPath, renameImpl)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw err
  }
}

function sweepOrphanTempFiles(worktreeRoot: string, relPaths: readonly string[]): void {
  const realWorktree = resolveWorktreeOnce(worktreeRoot)
  if (!realWorktree) return

  const checkedDirs = new Map<string, string[]>()
  for (const relPath of relPaths) {
    const safe = resolveSafeWorktreePath(worktreeRoot, relPath, realWorktree)
    if (!safe.ok) continue
    const dir = dirname(safe.absPath)
    const targetPrefix = `${basename(safe.absPath)}.sdd-tmp-`
    let entries = checkedDirs.get(dir)
    if (entries === undefined) {
      try {
        entries = readdirSync(dir)
      } catch {
        entries = []
      }
      checkedDirs.set(dir, entries)
    }
    for (const entry of entries) {
      if (entry.startsWith(targetPrefix)) {
        try {
          unlinkSync(join(dir, entry))
        } catch {
          // Ignore locked or already-removed temp file.
        }
      }
    }
  }
}

export class ApplyService {
  private readonly storage: StateDatabase

  constructor(storage: StateDatabase) {
    this.storage = storage
  }

  applyApproved(decisionId: string, hooks?: ApplyHooks): ApplyResult {
    type SetupOutcome =
      | { readonly kind: 'existing'; readonly applyOpId: string }
      | { readonly kind: 'created'; readonly applyOpId: string }
      | { readonly kind: 'error'; readonly result: ApplyResult }

    const setup = this.storage.inTransaction<SetupOutcome>(() => {
      const existingOp = this.storage
        .stmt('SELECT apply_op_id FROM apply_operations WHERE decision_id = ?')
        .get(decisionId) as { apply_op_id: string } | undefined

      if (existingOp) {
        return { kind: 'existing', applyOpId: existingOp.apply_op_id }
      }

      const decisionRow = this.storage
        .stmt(
          `SELECT d.decision_id, d.proposal_id, d.revision_id, d.project_id, d.worktree_id, d.decision,
                  r.state AS rev_state, p.worktree_root
           FROM decisions d
           JOIN revisions r ON r.revision_id = d.revision_id
           JOIN projects p ON p.project_id = d.project_id AND p.worktree_id = d.worktree_id
           WHERE d.decision_id = ?`,
        )
        .get(decisionId) as
        | {
            decision_id: string
            proposal_id: string
            revision_id: string
            project_id: string
            worktree_id: string
            decision: string
            rev_state: RevisionState
            worktree_root: string
          }
        | undefined

      if (!decisionRow) {
        return {
          kind: 'error',
          result: { ok: false, kind: 'not_found', message: `Decision ${decisionId} not found.` },
        }
      }
      if (decisionRow.decision !== 'approve' || decisionRow.rev_state !== 'approved') {
        return {
          kind: 'error',
          result: {
            ok: false,
            kind: 'not_approved',
            message: `Decision ${decisionId} is not in applyable 'approved' state (current: ${decisionRow.rev_state}).`,
          },
        }
      }

      const revFiles = this.storage
        .stmt(
          `SELECT path, op, before_sha, after_sha, after_blob
           FROM revision_files WHERE revision_id = ? ORDER BY path ASC`,
        )
        .all(decisionRow.revision_id) as Array<{
        path: string
        op: FileChangeOp
        before_sha: string | null
        after_sha: string | null
        after_blob: Uint8Array | null
      }>

      // Preflight: every target file must currently match either before_sha or after_sha.
      const preResolvedWorktree = resolveWorktreeOnce(decisionRow.worktree_root)
      const changedFiles: string[] = []
      for (const f of revFiles) {
        const check = inspectDiskTarget(
          decisionRow.worktree_root,
          f.path,
          f.before_sha,
          f.after_sha,
          preResolvedWorktree,
        )
        if (check.kind !== 'before' && check.kind !== 'after') {
          changedFiles.push(f.path)
        }
      }

      const now = new Date().toISOString()
      if (changedFiles.length > 0) {
        this.storage
          .stmt(
            `UPDATE revisions SET state = 'baseline_changed', updated_at = ?
             WHERE revision_id = ? AND state = 'approved'`,
          )
          .run(now, decisionRow.revision_id)
        return {
          kind: 'error',
          result: {
            ok: false,
            kind: 'baseline_changed',
            message: `Baseline changed before apply for: ${changedFiles.join(', ')}`,
            changedFiles,
          },
        }
      }

      const updatedRev = this.storage
        .stmt(
          `UPDATE revisions SET state = 'applying', updated_at = ?
           WHERE revision_id = ? AND state = 'approved'`,
        )
        .run(now, decisionRow.revision_id)

      if (updatedRev.changes !== 1) {
        return {
          kind: 'error',
          result: {
            ok: false,
            kind: 'not_approved',
            message: `Decision ${decisionId} changed state before apply lock acquired.`,
          },
        }
      }

      const applyOpId = `APP-${randomUUID().slice(0, 12)}`
      this.storage
        .stmt(
          `INSERT INTO apply_operations (
            apply_op_id, decision_id, proposal_id, revision_id,
            project_id, worktree_id, worktree_root, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'applying', ?, ?)`,
        )
        .run(
          applyOpId,
          decisionRow.decision_id,
          decisionRow.proposal_id,
          decisionRow.revision_id,
          decisionRow.project_id,
          decisionRow.worktree_id,
          decisionRow.worktree_root,
          now,
          now,
        )

      const insertFile = this.storage.stmt(
        `INSERT INTO apply_files (
          apply_op_id, path, op, before_sha, after_sha, after_blob, status, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      for (const f of revFiles) {
        insertFile.run(
          applyOpId,
          f.path,
          f.op,
          f.before_sha,
          f.after_sha,
          f.after_blob,
          now,
        )
      }

      return { kind: 'created', applyOpId }
    })

    if (setup.kind === 'error') {
      return setup.result
    }
    if (setup.kind === 'existing') {
      return this.runApplyOperation(setup.applyOpId, hooks)
    }

    hooks?.afterDecisionCommitted?.()
    return this.runApplyOperation(setup.applyOpId, hooks)
  }

  recoverPending(hooks?: ApplyHooks): ApplyResult[] {
    const rows = this.storage
      .stmt(`SELECT apply_op_id, worktree_root FROM apply_operations WHERE status = 'applying' ORDER BY created_at ASC`)
      .all() as Array<{ apply_op_id: string; worktree_root: string }>

    return rows.map((r) => {
      const pendingPaths = (
        this.storage
          .stmt(`SELECT path FROM apply_files WHERE apply_op_id = ? AND status = 'pending'`)
          .all(r.apply_op_id) as Array<{ path: string }>
      ).map((p) => p.path)
      if (pendingPaths.length > 0) {
        sweepOrphanTempFiles(r.worktree_root, pendingPaths)
      }
      return this.runApplyOperation(r.apply_op_id, hooks)
    })
  }

  private runApplyOperation(applyOpId: string, hooks?: ApplyHooks): ApplyResult {
    const opRow = this.storage
      .stmt(
        `SELECT apply_op_id, decision_id, revision_id, worktree_root, status, error_message
         FROM apply_operations WHERE apply_op_id = ?`,
      )
      .get(applyOpId) as
      | {
          apply_op_id: string
          decision_id: string
          revision_id: string
          worktree_root: string
          status: string
          error_message: string | null
        }
      | undefined

    if (!opRow) {
      return { ok: false, kind: 'not_found', message: `Apply operation ${applyOpId} not found.` }
    }

    if (opRow.status === 'conflict') {
      return {
        ok: false,
        kind: 'conflict',
        message: opRow.error_message ?? `Apply operation ${applyOpId} is in conflict state.`,
        applyOpId,
      }
    }

    const fileRows = this.storage
      .stmt(
        `SELECT id, path, op, before_sha, after_sha, after_blob, status
         FROM apply_files WHERE apply_op_id = ? ORDER BY id ASC`,
      )
      .all(applyOpId) as Array<{
      id: number
      path: string
      op: FileChangeOp
      before_sha: string | null
      after_sha: string | null
      after_blob: Uint8Array | null
      status: string
    }>

    if (opRow.status === 'applied') {
      return {
        ok: true,
        kind: 'applied',
        applyOpId,
        decisionId: opRow.decision_id,
        revisionId: opRow.revision_id,
        verifiedDoneCount: fileRows.length,
        filesWrittenCount: 0,
      }
    }

    const preResolvedWorktree = resolveWorktreeOnce(opRow.worktree_root)
    let verifiedDoneCount = 0
    let filesWrittenCount = 0

    for (let idx = 0; idx < fileRows.length; idx += 1) {
      const f = fileRows[idx]
      if (f.status === 'done') {
        verifiedDoneCount += 1
        continue
      }

      const check = inspectDiskTarget(
        opRow.worktree_root,
        f.path,
        f.before_sha,
        f.after_sha,
        preResolvedWorktree,
      )
      const now = new Date().toISOString()

      if (check.kind === 'after') {
        this.storage.inTransaction(() => {
          this.storage
            .stmt(`UPDATE apply_files SET status = 'done', detail = 'already_at_target', updated_at = ? WHERE id = ?`)
            .run(now, f.id)
        })
        verifiedDoneCount += 1
        continue
      }

      if (check.kind === 'before' && check.absPath) {
        if (f.op === 'delete') {
          unlinkSync(check.absPath)
        } else {
          const bytes = f.after_blob ?? EMPTY_BUFFER
          writeAtomicTempAndReplace(check.absPath, bytes, hooks?.renameImpl)
        }
        filesWrittenCount += 1

        this.storage.inTransaction(() => {
          this.storage
            .stmt(`UPDATE apply_files SET status = 'done', detail = 'written', updated_at = ? WHERE id = ?`)
            .run(now, f.id)
        })
        verifiedDoneCount += 1
        hooks?.afterFileWritten?.(idx)
        continue
      }

      // Third unexpected content or unsupported target: stop, preserve disk content, mark conflict.
      const msg = `Conflict on ${f.path}: ${check.reason ?? 'unexpected disk content'}`
      this.storage.inTransaction(() => {
        this.storage
          .stmt(`UPDATE apply_files SET status = 'conflict', detail = ?, updated_at = ? WHERE id = ?`)
          .run(msg, now, f.id)
        this.storage
          .stmt(`UPDATE apply_operations SET status = 'conflict', error_message = ?, updated_at = ? WHERE apply_op_id = ?`)
          .run(msg, now, applyOpId)
        this.storage
          .stmt(`UPDATE revisions SET state = 'apply_conflict', updated_at = ? WHERE revision_id = ?`)
          .run(now, opRow.revision_id)
      })
      return {
        ok: false,
        kind: 'conflict',
        message: msg,
        applyOpId,
        conflictPath: f.path,
      }
    }

    const doneAt = new Date().toISOString()
    this.storage.inTransaction(() => {
      this.storage
        .stmt(`UPDATE apply_operations SET status = 'applied', updated_at = ? WHERE apply_op_id = ?`)
        .run(doneAt, applyOpId)
      this.storage
        .stmt(`UPDATE revisions SET state = 'applied', updated_at = ? WHERE revision_id = ?`)
        .run(doneAt, opRow.revision_id)
    })

    return {
      ok: true,
      kind: 'applied',
      applyOpId,
      decisionId: opRow.decision_id,
      revisionId: opRow.revision_id,
      verifiedDoneCount,
      filesWrittenCount,
    }
  }
}
