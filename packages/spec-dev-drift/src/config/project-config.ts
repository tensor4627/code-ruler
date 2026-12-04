import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { normalizeWorktreeRelativePath } from '../proposals/snapshot.ts'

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
  for (const item of raw) {
    if (typeof item !== 'string') return `${fieldName} entries must be strings.`
    const check = normalizeWorktreeRelativePath(item)
    if (!check.ok) return `${fieldName} contains invalid path "${item}": ${check.detail}`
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
    verification.push({ id: entry.id.trim(), description: entry.description.trim() })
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
  if (!existsSync(configPath)) {
    return {
      ok: true,
      configured: false,
      configPath,
      config: DEFAULT_UNCONFIGURED_CONFIG,
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'))
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, configPath, message: `Failed to parse ${PROJECT_CONFIG_REL_PATH}: ${msg}` }
  }

  const validated = validateProjectConfig(parsed)
  if (!validated.ok) {
    return { ok: false, configPath, message: validated.message }
  }
  return {
    ok: true,
    configured: true,
    configPath,
    config: validated.config,
  }
}

export function saveProjectConfig(projectRoot: string, rawConfig: unknown):
  | { readonly ok: true; readonly configPath: string; readonly config: ProjectConfig }
  | { readonly ok: false; readonly message: string } {
  const validated = validateProjectConfig(rawConfig)
  if (!validated.ok) return validated

  const configPath = join(projectRoot, PROJECT_CONFIG_REL_PATH)
  mkdirSync(dirname(configPath), { recursive: true })
  const tmpPath = `${configPath}.tmp-${process.pid}`
  writeFileSync(tmpPath, JSON.stringify(validated.config, null, 2) + '\n', 'utf8')
  renameSync(tmpPath, configPath)
  return { ok: true, configPath, config: validated.config }
}
