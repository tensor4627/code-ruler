import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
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
  const abs = resolve(inputPath)
  let canonical: string
  try {
    canonical = realpathSync(abs)
  } catch {
    // Walk upward to the deepest existing ancestor so non-existent targets inherit symlink resolution.
    let probe = abs
    const suffixParts: string[] = []
    while (true) {
      try {
        const realAncestor = realpathSync(probe)
        canonical = suffixParts.length > 0 ? resolve(realAncestor, ...suffixParts.reverse()) : realAncestor
        break
      } catch {
        const parent = dirname(probe)
        if (parent === probe) {
          canonical = abs
          break
        }
        suffixParts.push(basename(probe))
        probe = parent
      }
    }
  }
  let forward = canonical.normalize('NFC').replaceAll('\\', '/')
  if (forward.length > 1 && !/^[a-zA-Z]:\/$/.test(forward)) {
    forward = forward.replace(/\/+$/, '')
  }
  return process.platform === 'win32' ? forward.toLowerCase() : forward
}

export function computePathId(inputPath: string): string {
  return sha256Hex(normalizeCanonicalPath(inputPath))
}

export function resolveBindingIds(binding: {
  readonly projectRoot: string
  readonly worktreeRoot: string
}): { readonly projectId: string; readonly worktreeId: string } {
  const projectId = computePathId(binding.projectRoot)
  const worktreeId =
    binding.worktreeRoot === binding.projectRoot
      ? projectId
      : computePathId(binding.worktreeRoot)
  return { projectId, worktreeId }
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function computeReviewDigest(input: ReviewDigestInput): string {
  const sortedFiles = [...input.files]
    .sort((a, b) => {
      return (
        compareLex(a.path, b.path) ||
        compareLex(a.op, b.op) ||
        compareLex(a.beforeSha ?? '', b.beforeSha ?? '') ||
        compareLex(a.afterSha ?? '', b.afterSha ?? '')
      )
    })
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
