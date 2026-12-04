import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { stableStringify } from './stable-json.ts'

export type FileChangeOp = 'add' | 'modify' | 'delete'

export interface ReviewDigestFileInput {
  readonly path: string
  readonly op: FileChangeOp
  readonly beforeSha: string | null
  readonly afterSha: string | null
}

export interface ReviewDigestInput {
  readonly projectId: string
  readonly worktreeId: string
  readonly proposalId: string
  readonly revision: number
  readonly files: readonly ReviewDigestFileInput[]
  readonly rationale: string
  readonly evidenceVersion: string
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

export function normalizeCanonicalPath(inputPath: string): string {
  let canonical: string
  try {
    canonical = realpathSync(inputPath)
  } catch {
    canonical = resolve(inputPath)
  }
  const forward = canonical.replaceAll('\\', '/')
  return process.platform === 'win32' ? forward.toLowerCase() : forward
}

export function computePathId(inputPath: string): string {
  return sha256Hex(normalizeCanonicalPath(inputPath))
}

export function computeReviewDigest(input: ReviewDigestInput): string {
  const sortedFiles = [...input.files]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => ({
      path: f.path,
      op: f.op,
      beforeSha: f.beforeSha ?? null,
      afterSha: f.afterSha ?? null,
    }))

  const payload = {
    schema: 1,
    projectId: input.projectId,
    worktreeId: input.worktreeId,
    proposalId: input.proposalId,
    revision: input.revision,
    files: sortedFiles,
    rationale: input.rationale,
    evidenceVersion: input.evidenceVersion,
  }

  return sha256Hex(stableStringify(payload))
}

export function shortDigestCode(digest: string): string {
  return digest.slice(0, 8)
}
