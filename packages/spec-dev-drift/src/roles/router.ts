import { randomUUID } from 'node:crypto'
import type { ProjectConfig } from '../config/project-config.ts'
import { resolveBindingIds } from '../core/digest.ts'
import type { StateDatabase } from '../storage/db.ts'
import type { SddRole } from './model-policy.ts'

export type TaskKind = 'bugfix' | 'behavior_change' | 'spec_change' | 'audit'

export interface RouteTaskInput {
  readonly taskKind: TaskKind
  readonly touchesSpecFiles?: boolean
  readonly specMeaningOrScopeChange?: boolean
  readonly permissionChange?: boolean
  readonly projectConfig: ProjectConfig
  readonly maxParallelDev?: number
}

export interface RouteTaskResult {
  readonly roles: readonly SddRole[]
  readonly primaryRole: SddRole
  readonly requiresProposalApproval: boolean
  readonly requireDriftAudit: boolean
  readonly maxParallelDev: number
  readonly reason: string
}

const MAX_PARALLEL_DEV_CAP = 4

export function routeTask(input: RouteTaskInput): RouteTaskResult {
  const rawParallel = input.maxParallelDev ?? 2
  if (!Number.isInteger(rawParallel) || rawParallel < 1) {
    throw new RangeError(`maxParallelDev must be a positive integer (received ${rawParallel}).`)
  }
  const maxParallelDev = Math.min(MAX_PARALLEL_DEV_CAP, rawParallel)
  const auditTriggers = new Set(input.projectConfig.auditOn)

  if (input.taskKind === 'audit') {
    return {
      roles: ['drift'],
      primaryRole: 'drift',
      requiresProposalApproval: false,
      requireDriftAudit: true,
      maxParallelDev,
      reason: 'Explicit audit routes directly to isolated read-only Drift session.',
    }
  }

  if (input.taskKind === 'bugfix' && !input.touchesSpecFiles && !input.specMeaningOrScopeChange && !input.permissionChange) {
    return {
      roles: ['dev'],
      primaryRole: 'dev',
      requiresProposalApproval: false,
      requireDriftAudit: false,
      maxParallelDev,
      reason: 'In-contract bugfix runs Dev only without generating spec proposals or spawning Spec/Drift.',
    }
  }

  const triggeredByConfig =
    (input.specMeaningOrScopeChange &&
      (auditTriggers.has('spec-meaning-change') || auditTriggers.has('spec-scope-change'))) ||
    (input.permissionChange && auditTriggers.has('permission-change'))

  return {
    roles: triggeredByConfig ? ['spec', 'drift', 'dev'] : ['spec', 'dev'],
    primaryRole: 'spec',
    requiresProposalApproval: true,
    requireDriftAudit: Boolean(triggeredByConfig),
    maxParallelDev,
    reason: triggeredByConfig
      ? 'Contract/scope/permission change routes to Spec, requires Drift independent check per auditOn, then Dev.'
      : 'Behavior/spec change routes to Spec for proposal approval before Dev implementation.',
  }
}

export interface HandoffPayload {
  readonly taskId: string
  readonly scope: string
  readonly baseline: string
  readonly target: string
  readonly clauses: readonly string[]
  readonly ownedFiles: readonly string[]
  readonly authorizations: readonly Record<string, unknown>[]
  readonly verificationResults: readonly Record<string, unknown>[]
  readonly openQuestions: readonly string[]
}

export interface HandoffRecord {
  readonly handoffId: string
  readonly projectId: string
  readonly worktreeId: string
  readonly fromRole: SddRole | 'user' | 'maintainer'
  readonly toRole: SddRole | 'maintainer'
  readonly payload: HandoffPayload
  readonly createdAt: string
}

export class HandoffService {
  private readonly storage: StateDatabase

  constructor(storage: StateDatabase) {
    this.storage = storage
  }

  createHandoff(args: {
    readonly projectRoot: string
    readonly worktreeRoot: string
    readonly fromRole: SddRole | 'user' | 'maintainer'
    readonly toRole: SddRole | 'maintainer'
    readonly payload: HandoffPayload
  }): HandoffRecord {
    const { projectId, worktreeId } = resolveBindingIds(args)
    const handoffId = `HO-${randomUUID().slice(0, 12)}`
    const createdAt = new Date().toISOString()

    this.storage.inTransaction(() => {
      this.storage
        .stmt(
          `INSERT INTO handoffs (
            handoff_id, project_id, worktree_id, from_role, to_role, payload_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          handoffId,
          projectId,
          worktreeId,
          args.fromRole,
          args.toRole,
          JSON.stringify(args.payload),
          createdAt,
        )
    })

    return {
      handoffId,
      projectId,
      worktreeId,
      fromRole: args.fromRole,
      toRole: args.toRole,
      payload: args.payload,
      createdAt,
    }
  }

  listHandoffs(binding: { readonly projectRoot: string; readonly worktreeRoot: string }): HandoffRecord[] {
    const { projectId, worktreeId } = resolveBindingIds(binding)
    const rows = this.storage
      .stmt(
        `SELECT handoff_id, project_id, worktree_id, from_role, to_role, payload_json, created_at
         FROM handoffs WHERE project_id = ? AND worktree_id = ? ORDER BY created_at ASC`,
      )
      .all(projectId, worktreeId) as Array<{
      handoff_id: string
      project_id: string
      worktree_id: string
      from_role: SddRole | 'user' | 'maintainer'
      to_role: SddRole | 'maintainer'
      payload_json: string
      created_at: string
    }>

    return rows.map((r) => ({
      handoffId: r.handoff_id,
      projectId: r.project_id,
      worktreeId: r.worktree_id,
      fromRole: r.from_role,
      toRole: r.to_role,
      payload: JSON.parse(r.payload_json) as HandoffPayload,
      createdAt: r.created_at,
    }))
  }
}
