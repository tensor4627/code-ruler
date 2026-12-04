import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { renameWithRetry } from '../proposals/apply.ts'
import { normalizeWorktreeRelativePath, resolveSafeWorktreePath } from '../proposals/snapshot.ts'

export const PROJECT_CONFIG_REL_PATH = '.dsh/spec-dev-drift.json'

export interface ProjectVerificationEntry {
  readonly id: string
  readonly description: string
}

export interface ProjectConfig {
  readonly schemaVersion: 1
  readonly specFiles: readonly string[]
  readonly approval: {
    readonly requiredFor: readonly string[]
  }
  readonly auditOn: readonly string[]
  readonly verification: readonly ProjectVerificationEntry[]
}

export const DEFAULT_UNCONFIGURED_CONFIG: ProjectConfig = {
  schemaVersion: 1,
  specFiles: [],
  approval: { requiredFor: [] },
  auditOn: ['spec-meaning-change', 'spec-scope-change', 'permission-change'],
  verification: [],
}

export type LoadProjectConfigResult =
  | { readonly ok: true; readonly configured: boolean; readonly configPath: string; readonly config: ProjectConfig }
  | { readonly ok: false; readonly configPath: string; readonly message: string }

const ALLOWED_TOP_KEYS = new Set(['schemaVersion', 'specFiles', 'approval', 'auditOn', 'verification'])
const FORBIDDEN_PRIVILEGE_KEYS = new Set([
  'shellCommand',
  'exec',
  'command',
  'credentials',
  'apiKey',
  'providerOverride',
  'modelOverride',
  'env',
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateRelativePathArray(fieldName: string, raw: unknown): readonly string[] | string {
  if (!Array.isArray(raw)) return `${fieldName} must be an array of relative paths.`
  const normalized: string[] = []
  const seenLower = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') return `${fieldName} entries must be strings.`
    const check = normalizeWorktreeRelativePath(item)
    if (!check.ok) return `${fieldName} contains invalid path "${item}": ${check.detail}`
    const lower = check.relPath.toLowerCase()
    if (seenLower.has(lower)) {
      return `${fieldName} contains duplicate path entry: ${check.relPath}`
    }
    seenLower.add(lower)
    normalized.push(check.relPath)
  }
  return normalized
}

export function validateProjectConfig(raw: unknown):
  | { readonly ok: true; readonly config: ProjectConfig }
  | { readonly ok: false; readonly message: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, message: 'Project config must be a JSON object.' }
  }

  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_PRIVILEGE_KEYS.has(key)) {
      return { ok: false, message: `Forbidden privilege/execution field in project config: ${key}` }
    }
    if (!ALLOWED_TOP_KEYS.has(key)) {
      return { ok: false, message: `Unsupported field in project config: ${key}` }
    }
  }

  if (raw.schemaVersion !== 1) {
    return { ok: false, message: `Unsupported schemaVersion: ${String(raw.schemaVersion)} (expected 1).` }
  }

  const specFiles = validateRelativePathArray('specFiles', raw.specFiles)
  if (typeof specFiles === 'string') return { ok: false, message: specFiles }

  if (!isPlainRecord(raw.approval)) {
    return { ok: false, message: 'approval must be an object with requiredFor.' }
  }
  for (const k of Object.keys(raw.approval)) {
    if (k !== 'requiredFor') {
      return { ok: false, message: `Unsupported field in approval: ${k}` }
    }
  }
  const requiredFor = validateRelativePathArray('approval.requiredFor', raw.approval.requiredFor)
  if (typeof requiredFor === 'string') return { ok: false, message: requiredFor }

  if (!Array.isArray(raw.auditOn) || !raw.auditOn.every((x) => typeof x === 'string' && x.trim().length > 0)) {
    return { ok: false, message: 'auditOn must be an array of non-empty strings.' }
  }

  if (!Array.isArray(raw.verification)) {
    return { ok: false, message: 'verification must be an array of { id, description }.' }
  }
  const verification: ProjectVerificationEntry[] = []
  const seenVerificationIds = new Set<string>()
  for (const entry of raw.verification) {
    if (!isPlainRecord(entry)) {
      return { ok: false, message: 'verification entries must be objects.' }
    }
    for (const k of Object.keys(entry)) {
      if (FORBIDDEN_PRIVILEGE_KEYS.has(k)) {
        return { ok: false, message: `Forbidden field in verification entry: ${k}` }
      }
      if (k !== 'id' && k !== 'description') {
        return { ok: false, message: `Unsupported field in verification entry: ${k}` }
      }
    }
    if (typeof entry.id !== 'string' || !entry.id.trim() || typeof entry.description !== 'string' || !entry.description.trim()) {
      return { ok: false, message: 'verification entries require non-empty id and description.' }
    }
    const id = entry.id.trim()
    if (seenVerificationIds.has(id)) {
      return { ok: false, message: `Duplicate verification entry id: ${id}` }
    }
    seenVerificationIds.add(id)
    verification.push({ id, description: entry.description.trim() })
  }

  return {
    ok: true,
    config: {
      schemaVersion: 1,
      specFiles,
      approval: { requiredFor },
      auditOn: raw.auditOn.map((x) => x.trim()),
      verification,
    },
  }
}

export function loadProjectConfig(projectRoot: string): LoadProjectConfigResult {
  const configPath = join(projectRoot, PROJECT_CONFIG_REL_PATH)
  const safe = resolveSafeWorktreePath(projectRoot, PROJECT_CONFIG_REL_PATH)
  if (!safe.ok) {
    if (safe.reason === 'invalid_path' && !existsSync(projectRoot)) {
      return {
        ok: true,
        configured: false,
        configPath,
        config: DEFAULT_UNCONFIGURED_CONFIG,
      }
    }
    return { ok: false, configPath, message: `Unsafe config path ${PROJECT_CONFIG_REL_PATH}: ${safe.detail}` }
  }

  if (!existsSync(safe.absPath)) {
    return {
      ok: true,
      configured: false,
      configPath: safe.absPath,
      config: DEFAULT_UNCONFIGURED_CONFIG,
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(safe.absPath, 'utf8'))
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, configPath: safe.absPath, message: `Failed to parse ${PROJECT_CONFIG_REL_PATH}: ${msg}` }
  }

  const validated = validateProjectConfig(parsed)
  if (!validated.ok) {
    return { ok: false, configPath: safe.absPath, message: validated.message }
  }
  return {
    ok: true,
    configured: true,
    configPath: safe.absPath,
    config: validated.config,
  }
}

export function saveProjectConfig(projectRoot: string, rawConfig: unknown):
  | { readonly ok: true; readonly configPath: string; readonly config: ProjectConfig }
  | { readonly ok: false; readonly message: string } {
  const validated = validateProjectConfig(rawConfig)
  if (!validated.ok) return validated

  mkdirSync(projectRoot, { recursive: true })
  const safe = resolveSafeWorktreePath(projectRoot, PROJECT_CONFIG_REL_PATH)
  if (!safe.ok) {
    return { ok: false, message: `Unsafe config path ${PROJECT_CONFIG_REL_PATH}: ${safe.detail}` }
  }

  const configPath = safe.absPath
  mkdirSync(dirname(configPath), { recursive: true })
  const tmpPath = `${configPath}.sdd-tmp-${process.pid}-${randomUUID().slice(0, 8)}`
  const payload = Buffer.from(JSON.stringify(validated.config, null, 2) + '\n', 'utf8')
  const fd = openSync(tmpPath, 'wx')
  try {
    let offset = 0
    while (offset < payload.length) {
      offset += writeSync(fd, payload, offset, payload.length - offset)
    }
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  try {
    renameWithRetry(tmpPath, configPath)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw err
  }
  return { ok: true, configPath, config: validated.config }
}
