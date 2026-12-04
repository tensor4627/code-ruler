import { computePathId } from '../core/digest.ts'
import type { PartialModelOverride, SddRole } from '../roles/model-policy.ts'
import type { StateDatabase } from '../storage/db.ts'

export type SettingsScope = 'profile' | 'project'

export interface StoredRoleSetting {
  readonly scope: SettingsScope
  readonly scopeId: string
  readonly role: SddRole
  readonly override: PartialModelOverride
  readonly updatedAt: string
}

export const DEFAULT_PROFILE_SCOPE_ID = 'default'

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
    return this.upsertOverride('profile', profileScopeId, role, override)
  }

  setProjectOverride(
    projectRoot: string,
    role: SddRole,
    override: PartialModelOverride,
  ): StoredRoleSetting {
    return this.upsertOverride('project', computePathId(projectRoot), role, override)
  }

  clearProfileOverride(role: SddRole, profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID): boolean {
    return this.deleteOverride('profile', profileScopeId, role)
  }

  clearProjectOverride(projectRoot: string, role: SddRole): boolean {
    return this.deleteOverride('project', computePathId(projectRoot), role)
  }

  getEffectiveOverrides(
    projectRoot: string,
    role: SddRole,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): {
    readonly profileUserOverride?: PartialModelOverride
    readonly projectUserOverride?: PartialModelOverride
  } {
    const projectId = computePathId(projectRoot)
    const profileRow = this.getRow('profile', profileScopeId, role)
    const projectRow = this.getRow('project', projectId, role)
    return {
      ...(profileRow ? { profileUserOverride: profileRow.override } : {}),
      ...(projectRow ? { projectUserOverride: projectRow.override } : {}),
    }
  }

  listSettings(
    projectRoot?: string,
    profileScopeId: string = DEFAULT_PROFILE_SCOPE_ID,
  ): StoredRoleSetting[] {
    const profileRows = this.storage
      .stmt(
        `SELECT scope, scope_id, role, mode, provider, model, reasoning_effort, updated_at
         FROM role_model_settings
         WHERE scope = 'profile' AND scope_id = ?
         ORDER BY role ASC`,
      )
      .all(profileScopeId) as Array<Record<string, unknown>>

    const projectRows = projectRoot
      ? (this.storage
          .stmt(
            `SELECT scope, scope_id, role, mode, provider, model, reasoning_effort, updated_at
             FROM role_model_settings
             WHERE scope = 'project' AND scope_id = ?
             ORDER BY role ASC`,
          )
          .all(computePathId(projectRoot)) as Array<Record<string, unknown>>)
      : []

    return [...profileRows, ...projectRows].map(mapSettingRow)
  }

  private upsertOverride(
    scope: SettingsScope,
    scopeId: string,
    role: SddRole,
    override: PartialModelOverride,
  ): StoredRoleSetting {
    const mode = override.mode ?? 'explicit'
    const provider = override.provider?.trim() || null
    const model = override.model?.trim() || null
    const reasoningEffort = override.reasoningEffort?.trim() || null
    const updatedAt = new Date().toISOString()

    this.storage.inTransaction(() => {
      this.storage
        .stmt(
          `INSERT INTO role_model_settings (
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

    return this.getRow(scope, scopeId, role)!
  }

  private deleteOverride(scope: SettingsScope, scopeId: string, role: SddRole): boolean {
    const res = this.storage.inTransaction(() => {
      return this.storage
        .stmt('DELETE FROM role_model_settings WHERE scope = ? AND scope_id = ? AND role = ?')
        .run(scope, scopeId, role)
    })
    return Number(res.changes) > 0
  }

  private getRow(scope: SettingsScope, scopeId: string, role: SddRole): StoredRoleSetting | null {
    const row = this.storage
      .stmt(
        `SELECT scope, scope_id, role, mode, provider, model, reasoning_effort, updated_at
         FROM role_model_settings
         WHERE scope = ? AND scope_id = ? AND role = ?`,
      )
      .get(scope, scopeId, role) as Record<string, unknown> | undefined
    return row ? mapSettingRow(row) : null
  }
}

function mapSettingRow(row: Record<string, unknown>): StoredRoleSetting {
  const mode = String(row.mode) as 'inherit' | 'explicit'
  const provider = row.provider ? String(row.provider) : undefined
  const model = row.model ? String(row.model) : undefined
  const reasoningEffort = row.reasoning_effort ? String(row.reasoning_effort) : undefined
  return {
    scope: String(row.scope) as SettingsScope,
    scopeId: String(row.scope_id),
    role: String(row.role) as SddRole,
    override: {
      mode,
      ...(provider !== undefined ? { provider } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    },
    updatedAt: String(row.updated_at),
  }
}
