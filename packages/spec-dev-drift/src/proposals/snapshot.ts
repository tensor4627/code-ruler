import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, normalize, relative, resolve } from 'node:path'
import { sha256Hex } from '../core/digest.ts'

export type UnsupportedReason =
  | 'invalid_path'
  | 'absolute_path'
  | 'path_escapes_worktree'
  | 'symlink'
  | 'not_regular_file'
  | 'binary_file'
  | 'invalid_utf8'

export type SnapshotResult =
  | {
      readonly status: 'ok'
      readonly path: string
      readonly exists: true
      readonly bytes: Buffer
      readonly text: string
      readonly sha256: string
    }
  | {
      readonly status: 'ok'
      readonly path: string
      readonly exists: false
      readonly bytes: null
      readonly text: null
      readonly sha256: null
    }
  | {
      readonly status: 'unsupported'
      readonly path: string
      readonly reason: UnsupportedReason
      readonly detail: string
    }

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true })
const CONTROL_CHAR_RE = /[\x00-\x1f]/
const TRAILING_DOT_OR_SPACE_RE = /[. ]$/
const WINDOWS_RESERVED_SEGMENT_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i

export function validateUtf8TextBytes(bytes: Uint8Array):
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'binary_file' | 'invalid_utf8'; readonly detail: string } {
  const buf = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (buf.indexOf(0) !== -1) {
    return { ok: false, reason: 'binary_file', detail: 'File contains NUL byte (binary content).' }
  }
  try {
    const text = utf8FatalDecoder.decode(bytes)
    return { ok: true, text }
  } catch {
    return { ok: false, reason: 'invalid_utf8', detail: 'File is not valid UTF-8.' }
  }
}

export function normalizeWorktreeRelativePath(rawPath: string):
  | { readonly ok: true; readonly relPath: string }
  | { readonly ok: false; readonly reason: 'invalid_path' | 'absolute_path' | 'path_escapes_worktree'; readonly detail: string } {
  if (!rawPath || typeof rawPath !== 'string') {
    return { ok: false, reason: 'invalid_path', detail: 'Path must be a non-empty string.' }
  }
  const nfcPath = rawPath.normalize('NFC')
  if (CONTROL_CHAR_RE.test(nfcPath)) {
    return { ok: false, reason: 'invalid_path', detail: 'Path contains control or NUL characters.' }
  }
  if (isAbsolute(nfcPath) || /^[a-zA-Z]:/.test(nfcPath) || nfcPath.startsWith('/') || nfcPath.startsWith('\\')) {
    return { ok: false, reason: 'absolute_path', detail: `Absolute path is not allowed: ${rawPath}` }
  }
  if (nfcPath.includes(':')) {
    return { ok: false, reason: 'invalid_path', detail: `Path contains forbidden colon character: ${rawPath}` }
  }
  const slashNormalized = nfcPath.replaceAll('\\', '/')
  const parts = slashNormalized.split('/').filter((p) => p.length > 0 && p !== '.')
  if (parts.length === 0) {
    return { ok: false, reason: 'invalid_path', detail: 'Path resolves to worktree root.' }
  }
  for (const part of parts) {
    if (part === '..') {
      return { ok: false, reason: 'path_escapes_worktree', detail: `Path escapes worktree: ${rawPath}` }
    }
    if (TRAILING_DOT_OR_SPACE_RE.test(part)) {
      return { ok: false, reason: 'invalid_path', detail: `Path segment ends with trailing dot or space: ${part}` }
    }
    if (WINDOWS_RESERVED_SEGMENT_RE.test(part)) {
      return { ok: false, reason: 'invalid_path', detail: `Path contains Windows reserved device name: ${part}` }
    }
  }
  return { ok: true, relPath: parts.join('/') }
}

export function resolveSafeWorktreePath(
  worktreeRoot: string,
  rawPath: string,
  preResolvedWorktree?: string,
):
  | { readonly ok: true; readonly relPath: string; readonly absPath: string; readonly realWorktree: string }
  | { readonly ok: false; readonly reason: UnsupportedReason; readonly detail: string; readonly relPath: string } {
  const norm = normalizeWorktreeRelativePath(rawPath)
  if (!norm.ok) {
    return { ok: false, reason: norm.reason, detail: norm.detail, relPath: rawPath }
  }

  let realWorktree: string
  if (preResolvedWorktree !== undefined) {
    realWorktree = preResolvedWorktree
  } else {
    try {
      realWorktree = realpathSync(worktreeRoot)
    } catch (err: unknown) {
      const code = (err as { code?: string }).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return {
          ok: false,
          reason: 'invalid_path',
          detail: `Worktree root is missing or not accessible: ${worktreeRoot}`,
          relPath: norm.relPath,
        }
      }
      throw err
    }
  }

  const absPath = resolve(realWorktree, norm.relPath)
  const relCheck = relative(realWorktree, absPath)
  if (!relCheck || relCheck.startsWith('..') || isAbsolute(relCheck)) {
    return {
      ok: false,
      reason: 'path_escapes_worktree',
      detail: `Resolved path escapes worktree: ${rawPath}`,
      relPath: norm.relPath,
    }
  }

  // Walk every segment from worktreeRoot down to target for symlinks and non-directory intermediates.
  const segments = norm.relPath.split('/')
  let cur = realWorktree
  for (let i = 0; i < segments.length; i += 1) {
    cur = resolve(cur, segments[i])
    let st
    try {
      st = lstatSync(cur)
    } catch (err: unknown) {
      const code = (err as { code?: string }).code
      if (code === 'ENOENT') {
        break
      }
      if (code === 'ENOTDIR') {
        return {
          ok: false,
          reason: 'not_regular_file',
          detail: `Intermediate path segment is not a directory: ${norm.relPath}`,
          relPath: norm.relPath,
        }
      }
      throw err
    }
    if (st.isSymbolicLink()) {
      return {
        ok: false,
        reason: 'symlink',
        detail: `Symbolic link is not supported: ${norm.relPath}`,
        relPath: norm.relPath,
      }
    }
    if (i < segments.length - 1 && !st.isDirectory()) {
      return {
        ok: false,
        reason: 'not_regular_file',
        detail: `Intermediate path segment is not a directory: ${norm.relPath}`,
        relPath: norm.relPath,
      }
    }
  }

  // Also ensure the deepest existing parent resolves inside realWorktree.
  let probe = absPath
  while (probe !== realWorktree) {
    const parent = dirname(probe)
    try {
      const realParent = realpathSync(parent)
      const parentRel = relative(realWorktree, realParent)
      if (parentRel.startsWith('..') || isAbsolute(parentRel)) {
        return {
          ok: false,
          reason: 'path_escapes_worktree',
          detail: `Parent resolves outside worktree: ${norm.relPath}`,
          relPath: norm.relPath,
        }
      }
      break
    } catch {
      probe = parent
    }
  }

  return { ok: true, relPath: norm.relPath, absPath: normalize(absPath), realWorktree }
}

export function captureWorktreeSnapshot(
  worktreeRoot: string,
  rawPath: string,
  preResolvedWorktree?: string,
): SnapshotResult {
  const resolved = resolveSafeWorktreePath(worktreeRoot, rawPath, preResolvedWorktree)
  if (!resolved.ok) {
    return {
      status: 'unsupported',
      path: resolved.relPath,
      reason: resolved.reason,
      detail: resolved.detail,
    }
  }

  let st
  try {
    st = lstatSync(resolved.absPath)
  } catch (err: unknown) {
    const code = (err as { code?: string }).code
    if (code === 'ENOENT') {
      return {
        status: 'ok',
        path: resolved.relPath,
        exists: false,
        bytes: null,
        text: null,
        sha256: null,
      }
    }
    if (code === 'ENOTDIR') {
      return {
        status: 'unsupported',
        path: resolved.relPath,
        reason: 'not_regular_file',
        detail: `Parent segment is not a directory: ${resolved.relPath}`,
      }
    }
    throw err
  }

  if (st.isSymbolicLink()) {
    return {
      status: 'unsupported',
      path: resolved.relPath,
      reason: 'symlink',
      detail: `Symbolic link is not supported: ${resolved.relPath}`,
    }
  }
  if (!st.isFile()) {
    return {
      status: 'unsupported',
      path: resolved.relPath,
      reason: 'not_regular_file',
      detail: `Target is not a regular file: ${resolved.relPath}`,
    }
  }

  const bytes = readFileSync(resolved.absPath)
  const textCheck = validateUtf8TextBytes(bytes)
  if (!textCheck.ok) {
    return {
      status: 'unsupported',
      path: resolved.relPath,
      reason: textCheck.reason,
      detail: textCheck.detail,
    }
  }

  return {
    status: 'ok',
    path: resolved.relPath,
    exists: true,
    bytes,
    text: textCheck.text,
    sha256: sha256Hex(bytes),
  }
}
