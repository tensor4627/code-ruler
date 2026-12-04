import { computePathId } from '../core/digest.ts'
import type { PartialModelOverride, SddRole } from '../roles/model-policy.ts'
import type { StateDatabase } from '../storage/db.ts'

export type SettingsScope = 'profile' | 'project'
export type RoleModelTier = 'primary' | 'subagent'

export const ALLOWED_AUDIT_TRIGGERS = [
  'spec-meaning-change',
  'spec-scope-change',
  'permission-change',
] as const

export const DEFAULT_AUDIT_ON: readonly string[] = [...ALLOWED_AUDIT_TRIGGERS]
export const DEFAULT_PROFILE_SCOPE_ID = 'default'

export interface StoredRoleSetting {
  readonly scope: SettingsScope
  readonly scopeId: string
  readonly role: SddRole
  readonly tier: RoleModelTier
  readonly override: PartialModelOverride
  readonly updatedAt: string
}

export interface RuntimePreferences {
  readonly autoDispatchEnabled: boolean
  readonly maxParallelDev: number
  readonly allowRoleSubagents: boolean
  readonly auditOn: readonly string[]
  readonly updatedAt: string
}

export interface ControlPlaneRoleConfig {
  readonly primary: PartialModelOverride
  readonly subagent: PartialModelOverride
}

export interface ControlPlaneSnapshot {
  readonly preferences: RuntimePreferences
  readonly roles: {
    readonly spec: ControlPlaneRoleConfig
    readonly dev: ControlPlaneRoleConfig
    readonly drift: ControlPlaneRoleConfig
  }
}

function tableNameForTier(tier: RoleModelTier): 'role_model_settings' | 'role_subagent_settings' {
  return tier === 'subagent' ? 'role_subagent_settings' : 'role_model_settings'
}

function normalizeAuditOn(raw: readonly string[] | undefined): readonly string[] {
  if (!raw) return [...DEFAULT_AUDIT_ON]
  const allowed = new Set<string>(ALLOWED_AUDIT_TRIGGERS)
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && allowed.has(item) && !seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

function defaultRuntimePreferences(): RuntimePreferences {
  return {
    autoDispatchEnabled: false,
    maxParallelDev: 2,
    allowRoleSubagents: true,
    auditOn: [...DEFAULT_AUDIT_ON],
    updatedAt: '',
  }
}

export class RoleSettingsService {
  private readonly storage: StateDatabase

  constructor(storage: StateDatabase) {
    this.storage = storage
  }

  setProfileOverride(
    role: SddRole,
    override: PartialModelOverride,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): StoredRoleSetting {
    return this.upsertOverride('profile', profileScopeId, role, 'primary', override)
  }

  setProjectOverride(
    projectRoot: string,
    role: SddRole,
    override: PartialModelOverride,
  ): StoredRoleSetting {
    return this.upsertOverride('project', computePathId(projectRoot), role, 'primary', override)
  }

  clearProfileOverride(role: SddRole, profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID): boolean {
    return this.deleteOverride('profile', profileScopeId, role, 'primary')
  }

  clearProjectOverride(projectRoot: string, role: SddRole): boolean {
    return this.deleteOverride('project', computePathId(projectRoot), role, 'primary')
  }

  getEffectiveOverrides(
    projectRoot: string,
    role: SddRole,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): {
    readonly profileUserOverride?: PartialModelOverride
    readonly projectUserOverride?: PartialModelOverride
  } {
    return this.getEffectiveOverridesForTier(projectRoot, role, 'primary', profileScopeId)
  }

  listSettings(
    projectRoot?: string,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): StoredRoleSetting[] {
    return this.listSettingsForTier('primary', projectRoot, profileScopeId)
  }

  setProfileSubagentOverride(
    role: SddRole,
    override: PartialModelOverride,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): StoredRoleSetting {
    return this.upsertOverride('profile', profileScopeId, role, 'subagent', override)
  }

  setProjectSubagentOverride(
    projectRoot: string,
    role: SddRole,
    override: PartialModelOverride,
  ): StoredRoleSetting {
    return this.upsertOverride('project', computePathId(projectRoot), role, 'subagent', override)
  }

  clearProfileSubagentOverride(role: SddRole, profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID): boolean {
    return this.deleteOverride('profile', profileScopeId, role, 'subagent')
  }

  clearProjectSubagentOverride(projectRoot: string, role: SddRole): boolean {
    return this.deleteOverride('project', computePathId(projectRoot), role, 'subagent')
  }

  getEffectiveSubagentOverrides(
    projectRoot: string,
    role: SddRole,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): {
    readonly profileUserOverride?: PartialModelOverride
    readonly projectUserOverride?: PartialModelOverride
  } {
    return this.getEffectiveOverridesForTier(projectRoot, role, 'subagent', profileScopeId)
  }

  listSubagentSettings(
    projectRoot?: string,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): StoredRoleSetting[] {
    return this.listSettingsForTier('subagent', projectRoot, profileScopeId)
  }

  getRuntimePreferences(profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID): RuntimePreferences {
    const row = this.storage
      .stmt(
        `SELECT scope_id, auto_dispatch_enabled, max_parallel_dev, allow_role_subagents, audit_on_json, updated_at
         FROM runtime_preferences
         WHERE scope_id = ?`,
      )
      .get(profileScopeId) as Record<string, unknown> | undefined
    if (!row) return defaultRuntimePreferences()
    let parsedAudit: readonly string[] = DEFAULT_AUDIT_ON
    try {
      const candidate = JSON.parse(String(row.audit_on_json)) as unknown
      if (Array.isArray(candidate)) {
        parsedAudit = normalizeAuditOn(candidate.filter((x): x is string => typeof x === 'string'))
      }
    } catch {
      parsedAudit = [...DEFAULT_AUDIT_ON]
    }
    const maxParallelRaw = Number(row.max_parallel_dev)
    return {
      autoDispatchEnabled: Number(row.auto_dispatch_enabled) === 1,
      maxParallelDev: Number.isInteger(maxParallelRaw) && maxParallelRaw >= 1 && maxParallelRaw <= 4 ? maxParallelRaw : 2,
      allowRoleSubagents: Number(row.allow_role_subagents) === 1,
      auditOn: parsedAudit,
      updatedAt: String(row.updated_at),
    }
  }

  updateRuntimePreferences(
    patch: {
      readonly autoDispatchEnabled?: boolean
      readonly maxParallelDev?: number
      readonly allowRoleSubagents?: boolean
      readonly auditOn?: readonly string[]
    },
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): RuntimePreferences {
    const current = this.getRuntimePreferences(profileScopeId)
    const nextAuto =
      patch.autoDispatchEnabled !== undefined ? Boolean(patch.autoDispatchEnabled) : current.autoDispatchEnabled
    let nextParallel = current.maxParallelDev
    if (patch.maxParallelDev !== undefined) {
      if (!Number.isInteger(patch.maxParallelDev) || patch.maxParallelDev < 1 || patch.maxParallelDev > 4) {
        throw new RangeError(`maxParallelDev must be an integer between 1 and 4 (received ${patch.maxParallelDev}).`)
      }
      nextParallel = patch.maxParallelDev
    }
    const nextSubagents =
      patch.allowRoleSubagents !== undefined ? Boolean(patch.allowRoleSubagents) : current.allowRoleSubagents
    const nextAuditOn = patch.auditOn !== undefined ? normalizeAuditOn(patch.auditOn) : current.auditOn
    const updatedAt = new Date().toISOString()

    this.storage.inTransaction(() => {
      this.storage
        .stmt(
          `INSERT INTO runtime_preferences (
            scope_id, auto_dispatch_enabled, max_parallel_dev, allow_role_subagents, audit_on_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(scope_id) DO UPDATE SET
            auto_dispatch_enabled = excluded.auto_dispatch_enabled,
            max_parallel_dev = excluded.max_parallel_dev,
            allow_role_subagents = excluded.allow_role_subagents,
            audit_on_json = excluded.audit_on_json,
            updated_at = excluded.updated_at`,
        )
        .run(
          profileScopeId,
          nextAuto ? 1 : 0,
          nextParallel,
          nextSubagents ? 1 : 0,
          JSON.stringify(nextAuditOn),
          updatedAt,
        )
    })

    return this.getRuntimePreferences(profileScopeId)
  }

  resetAllPreferences(profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID): ControlPlaneSnapshot {
    this.storage.inTransaction(() => {
      this.storage.stmt('DELETE FROM runtime_preferences WHERE scope_id = ?').run(profileScopeId)
      this.storage.stmt("DELETE FROM role_model_settings WHERE scope = 'profile' AND scope_id = ?").run(profileScopeId)
      this.storage.stmt("DELETE FROM role_subagent_settings WHERE scope = 'profile' AND scope_id = ?").run(profileScopeId)
    })
    return this.getControlPlaneSnapshot(undefined, profileScopeId)
  }

  getControlPlaneSnapshot(
    projectRoot?: string,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): ControlPlaneSnapshot {
    const preferences = this.getRuntimePreferences(profileScopeId)
    const resolveEffectiveOverride = (role: SddRole, tier: RoleModelTier): PartialModelOverride => {
      if (projectRoot) {
        const eff = this.getEffectiveOverridesForTier(projectRoot, role, tier, profileScopeId)
        return eff.projectUserOverride ?? eff.profileUserOverride ?? { mode: 'inherit' }
      }
      const row = this.getRow('profile', profileScopeId, role, tier)
      return row?.override ?? { mode: 'inherit' }
    }
    return {
      preferences,
      roles: {
        spec: {
          primary: resolveEffectiveOverride('spec', 'primary'),
          subagent: resolveEffectiveOverride('spec', 'subagent'),
        },
        dev: {
          primary: resolveEffectiveOverride('dev', 'primary'),
          subagent: resolveEffectiveOverride('dev', 'subagent'),
        },
        drift: {
          primary: resolveEffectiveOverride('drift', 'primary'),
          subagent: resolveEffectiveOverride('drift', 'subagent'),
        },
      },
    }
  }

  private getEffectiveOverridesForTier(
    projectRoot: string,
    role: SddRole,
    tier: RoleModelTier,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): {
    readonly profileUserOverride?: PartialModelOverride
    readonly projectUserOverride?: PartialModelOverride
  } {
    const projectId = computePathId(projectRoot)
    const profileRow = this.getRow('profile', profileScopeId, role, tier)
    const projectRow = this.getRow('project', projectId, role, tier)
    return {
      ...(profileRow ? { profileUserOverride: profileRow.override } : {}),
      ...(projectRow ? { projectUserOverride: projectRow.override } : {}),
    }
  }

  private listSettingsForTier(
    tier: RoleModelTier,
    projectRoot?: string,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): StoredRoleSetting[] {
    const table = tableNameForTier(tier)
    const profileRows = this.storage
      .stmt(
        `SELECT scope, scope_id, role, mode, provider, model, reasoning_effort, updated_at
         FROM ${table}
         WHERE scope = 'profile' AND scope_id = ?
         ORDER BY role ASC`,
      )
      .all(profileScopeId) as Array<Record<string, unknown>>

    const projectRows = projectRoot
      ? (this.storage
          .stmt(
            `SELECT scope, scope_id, role, mode, provider, model, reasoning_effort, updated_at
             FROM ${table}
             WHERE scope = 'project' AND scope_id = ?
             ORDER BY role ASC`,
          )
          .all(computePathId(projectRoot)) as Array<Record<string, unknown>>)
      : []

    return [...profileRows, ...projectRows].map((r) => mapSettingRow(r, tier))
  }

  private upsertOverride(
    scope: SettingsScope,
    scopeId: string,
    role: SddRole,
    tier: RoleModelTier,
    override: PartialModelOverride,
  ): StoredRoleSetting {
    const table = tableNameForTier(tier)
    const mode = override.mode ?? 'explicit'
    const provider = override.provider?.trim() || null
    const model = override.model?.trim() || null
    const reasoningEffort = override.reasoningEffort?.trim() || null
    const updatedAt = new Date().toISOString()

    this.storage.inTransaction(() => {
      this.storage
        .stmt(
          `INSERT INTO ${table} (
            scope, scope_id, role, mode, provider, model, reasoning_effort, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(scope, scope_id, role) DO UPDATE SET
            mode = excluded.mode,
            provider = excluded.provider,
            model = excluded.model,
            reasoning_effort = excluded.reasoning_effort,
            updated_at = excluded.updated_at`,
        )
        .run(
          scope,
          scopeId,
          role,
          mode,
          mode === 'inherit' ? null : provider,
          mode === 'inherit' ? null : model,
          mode === 'inherit' ? null : reasoningEffort,
          updatedAt,
        )
    })

    return this.getRow(scope, scopeId, role, tier)!
  }

  private deleteOverride(scope: SettingsScope, scopeId: string, role: SddRole, tier: RoleModelTier): boolean {
    const table = tableNameForTier(tier)
    const res = this.storage.inTransaction(() => {
      return this.storage
        .stmt(`DELETE FROM ${table} WHERE scope = ? AND scope_id = ? AND role = ?`)
        .run(scope, scopeId, role)
    })
    return Number(res.changes) > 0
  }

  private getRow(
    scope: SettingsScope,
    scopeId: string,
    role: SddRole,
    tier: RoleModelTier,
  ): StoredRoleSetting | null {
    const table = tableNameForTier(tier)
    const row = this.storage
      .stmt(
        `SELECT scope, scope_id, role, mode, provider, model, reasoning_effort, updated_at
         FROM ${table}
         WHERE scope = ? AND scope_id = ? AND role = ?`,
      )
      .get(scope, scopeId, role) as Record<string, unknown> | undefined
    return row ? mapSettingRow(row, tier) : null
  }
}

function mapSettingRow(row: Record<string, unknown>, tier: RoleModelTier): StoredRoleSetting {
  const mode = String(row.mode) as 'inherit' | 'explicit'
  const provider = row.provider ? String(row.provider) : undefined
  const model = row.model ? String(row.model) : undefined
  const reasoningEffort = row.reasoning_effort ? String(row.reasoning_effort) : undefined
  return {
    scope: String(row.scope) as SettingsScope,
    scopeId: String(row.scope_id),
    role: String(row.role) as SddRole,
    tier,
    override: {
      mode,
      ...(provider !== undefined ? { provider } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    },
    updatedAt: String(row.updated_at),
  }
}
