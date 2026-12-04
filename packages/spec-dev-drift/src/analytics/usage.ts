import { basename } from 'node:path'
import { computePathId } from '../core/digest.ts'
import { resolveHostService, type DshAgentSession, type DshPluginContext } from '../host/dsh-types.ts'
import type { StateDatabase } from '../storage/db.ts'

export type TrackedRole = 'lead' | 'spec' | 'dev' | 'drift'
export type TrackedTier = 'primary' | 'helper'
export type UsageRange = 'all' | '7d' | '24h'

const TRACKED_ROLES: readonly TrackedRole[] = ['lead', 'spec', 'dev', 'drift']
const TRACKED_ROLE_TIERS: ReadonlyArray<{ readonly role: TrackedRole; readonly tier: TrackedTier }> = [
  { role: 'lead', tier: 'primary' },
  { role: 'spec', tier: 'primary' },
  { role: 'spec', tier: 'helper' },
  { role: 'dev', tier: 'primary' },
  { role: 'dev', tier: 'helper' },
  { role: 'drift', tier: 'primary' },
]

export interface DispatchLineageRecord {
  readonly sessionId: string
  readonly rootSessionId: string
  readonly parentSessionId: string | null
  readonly projectId: string
  readonly projectRoot: string
  readonly role: TrackedRole
  readonly tier: TrackedTier
  readonly provider: string | null
  readonly model: string | null
  readonly createdAt: string
}

export interface TokenUsageInput {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly reasoningTokens?: number
}

export interface RecordUsageEventInput {
  readonly sessionId: string
  readonly eventSeq: number
  readonly rootSessionId: string
  readonly projectRoot: string
  readonly role: TrackedRole
  readonly tier: TrackedTier
  readonly provider: string
  readonly model: string
  readonly usage: TokenUsageInput
  readonly createdAt?: string
}

export interface RoleUsageBreakdown {
  readonly role: TrackedRole
  readonly calls: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly reasoningTokens: number
  readonly totalTokens: number
  readonly primaryTokens: number
  readonly helperTokens: number
  readonly sharePct: number
  readonly topModel: string | null
}

export interface RoleTierUsageBreakdown {
  readonly role: TrackedRole
  readonly tier: TrackedTier
  readonly calls: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly reasoningTokens: number
  readonly totalTokens: number
  readonly sharePct: number
}

export interface ModelUsageBreakdown {
  readonly provider: string
  readonly model: string
  readonly calls: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly reasoningTokens: number
  readonly totalTokens: number
  readonly sharePct: number
}

export interface ProjectUsageBreakdown {
  readonly projectId: string
  readonly projectRoot: string
  readonly projectName: string
  readonly calls: number
  readonly totalTokens: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly reasoningTokens: number
  readonly sharePct: number
  readonly lastActiveAt: string
  readonly roles: Record<TrackedRole, number>
}

export interface SessionUsageBreakdown {
  readonly rootSessionId: string
  readonly projectId: string
  readonly projectRoot: string
  readonly projectName: string
  readonly calls: number
  readonly totalTokens: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly reasoningTokens: number
  readonly sharePct: number
  readonly lastActiveAt: string
  readonly roles: Record<TrackedRole, number>
  readonly models: readonly string[]
}

export interface UsageAnalyticsSummary {
  readonly range: UsageRange
  readonly projectIdFilter: string | null
  readonly generatedAt: string
  readonly totals: {
    readonly calls: number
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cacheReadTokens: number
    readonly cacheWriteTokens: number
    readonly reasoningTokens: number
    readonly totalTokens: number
    readonly cacheHitRate: number
  }
  readonly byRole: readonly RoleUsageBreakdown[]
  readonly byRoleTier: readonly RoleTierUsageBreakdown[]
  readonly byModel: readonly ModelUsageBreakdown[]
  readonly byProject: readonly ProjectUsageBreakdown[]
  readonly bySession: readonly SessionUsageBreakdown[]
}

function nonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.trunc(value)
}

function roundPct(part: number, whole: number): number {
  if (whole <= 0 || part <= 0) return 0
  return Math.round((part / whole) * 1000) / 10
}

function cutoffIsoForRange(range: UsageRange, nowMs = Date.now()): string | null {
  if (range === '24h') return new Date(nowMs - 24 * 60 * 60 * 1000).toISOString()
  if (range === '7d') return new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString()
  return null
}

function projectNameFromRoot(projectRoot: string): string {
  const trimmed = projectRoot.replace(/[\\/]+$/, '')
  const name = basename(trimmed)
  return name || trimmed || 'workspace'
}

export class UsageAnalyticsService {
  private readonly storage: StateDatabase

  constructor(storage: StateDatabase) {
    this.storage = storage
  }

  recordDispatchLineage(args: {
    readonly sessionId: string
    readonly rootSessionId: string
    readonly parentSessionId?: string | null
    readonly projectRoot: string
    readonly role: TrackedRole
    readonly tier: TrackedTier
    readonly provider?: string | null
    readonly model?: string | null
  }): DispatchLineageRecord {
    const projectId = computePathId(args.projectRoot)
    const createdAt = new Date().toISOString()
    this.storage.inTransaction(() => {
      this.storage
        .stmt(
          `INSERT INTO dispatch_lineage (
            session_id, root_session_id, parent_session_id, project_id, project_root,
            role, tier, provider, model, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(session_id) DO UPDATE SET
            root_session_id = excluded.root_session_id,
            parent_session_id = excluded.parent_session_id,
            project_id = excluded.project_id,
            project_root = excluded.project_root,
            role = excluded.role,
            tier = excluded.tier,
            provider = excluded.provider,
            model = excluded.model`,
        )
        .run(
          args.sessionId,
          args.rootSessionId,
          args.parentSessionId ?? null,
          projectId,
          args.projectRoot,
          args.role,
          args.tier,
          args.provider ?? null,
          args.model ?? null,
          createdAt,
        )
    })
    return {
      sessionId: args.sessionId,
      rootSessionId: args.rootSessionId,
      parentSessionId: args.parentSessionId ?? null,
      projectId,
      projectRoot: args.projectRoot,
      role: args.role,
      tier: args.tier,
      provider: args.provider ?? null,
      model: args.model ?? null,
      createdAt,
    }
  }

  getLineage(sessionId: string): DispatchLineageRecord | null {
    const row = this.storage
      .stmt(
        `SELECT session_id, root_session_id, parent_session_id, project_id, project_root,
                role, tier, provider, model, created_at
         FROM dispatch_lineage WHERE session_id = ?`,
      )
      .get(sessionId) as Record<string, unknown> | undefined
    if (!row) return null
    return {
      sessionId: String(row.session_id),
      rootSessionId: String(row.root_session_id),
      parentSessionId: row.parent_session_id ? String(row.parent_session_id) : null,
      projectId: String(row.project_id),
      projectRoot: String(row.project_root),
      role: String(row.role) as TrackedRole,
      tier: String(row.tier) as TrackedTier,
      provider: row.provider ? String(row.provider) : null,
      model: row.model ? String(row.model) : null,
      createdAt: String(row.created_at),
    }
  }

  recordUsageEvent(input: RecordUsageEventInput): boolean {
    const inputTokens = nonNegativeInt(input.usage.inputTokens)
    const outputTokens = nonNegativeInt(input.usage.outputTokens)
    const cacheReadTokens = nonNegativeInt(input.usage.cacheReadTokens)
    const cacheWriteTokens = nonNegativeInt(input.usage.cacheWriteTokens)
    const reasoningTokens = nonNegativeInt(input.usage.reasoningTokens)
    const totalTokens = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens
    const projectId = computePathId(input.projectRoot)
    const createdAt = input.createdAt ?? new Date().toISOString()

    const res = this.storage.inTransaction(() => {
      return this.storage
        .stmt(
          `INSERT OR IGNORE INTO token_usage_events (
            session_id, event_seq, root_session_id, project_id, project_root,
            role, tier, provider, model,
            input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, total_tokens,
            created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.sessionId,
          nonNegativeInt(input.eventSeq),
          input.rootSessionId,
          projectId,
          input.projectRoot,
          input.role,
          input.tier,
          input.provider || 'unknown',
          input.model || 'unknown',
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          reasoningTokens,
          totalTokens,
          createdAt,
        )
    })
    return Number(res.changes) > 0
  }

  clearUsage(): { readonly deletedCount: number } {
    const res = this.storage.inTransaction(() => {
      return this.storage.stmt('DELETE FROM token_usage_events').run()
    })
    return { deletedCount: Number(res.changes) }
  }

  querySummary(options: { readonly range?: UsageRange; readonly projectId?: string | null; readonly nowMs?: number } = {}): UsageAnalyticsSummary {
    const range: UsageRange = options.range === '24h' || options.range === '7d' ? options.range : 'all'
    const projectIdFilter = options.projectId?.trim() ? options.projectId.trim() : null
    const cutoff = cutoffIsoForRange(range, options.nowMs)

    const clauses: string[] = []
    const params: Array<string> = []
    if (cutoff) {
      clauses.push('created_at >= ?')
      params.push(cutoff)
    }
    if (projectIdFilter) {
      clauses.push('project_id = ?')
      params.push(projectIdFilter)
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''

    const rows = this.storage
      .stmt(
        `SELECT session_id, event_seq, root_session_id, project_id, project_root,
                role, tier, provider, model,
                input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, total_tokens,
                created_at
         FROM token_usage_events
         ${whereSql}
         ORDER BY created_at DESC`,
      )
      .all(...params) as Array<Record<string, unknown>>

    let totalCalls = 0
    let totalInput = 0
    let totalOutput = 0
    let totalCacheRead = 0
    let totalCacheWrite = 0
    let totalReasoning = 0
    let totalTokens = 0

    type RoleAgg = {
      calls: number
      inputTokens: number
      outputTokens: number
      cacheReadTokens: number
      cacheWriteTokens: number
      reasoningTokens: number
      totalTokens: number
      primaryTokens: number
      helperTokens: number
      modelTotals: Map<string, number>
    }

    const roleMap = new Map<TrackedRole, RoleAgg>()
    for (const r of TRACKED_ROLES) {
      roleMap.set(r, {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        primaryTokens: 0,
        helperTokens: 0,
        modelTotals: new Map(),
      })
    }

    const roleTierMap = new Map<
      string,
      {
        role: TrackedRole
        tier: TrackedTier
        calls: number
        inputTokens: number
        outputTokens: number
        cacheReadTokens: number
        cacheWriteTokens: number
        reasoningTokens: number
        totalTokens: number
      }
    >()
    for (const rt of TRACKED_ROLE_TIERS) {
      roleTierMap.set(`${rt.role}:${rt.tier}`, {
        role: rt.role,
        tier: rt.tier,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      })
    }

    const modelMap = new Map<
      string,
      {
        provider: string
        model: string
        calls: number
        inputTokens: number
        outputTokens: number
        cacheReadTokens: number
        cacheWriteTokens: number
        reasoningTokens: number
        totalTokens: number
      }
    >()

    const projectMap = new Map<
      string,
      {
        projectId: string
        projectRoot: string
        calls: number
        totalTokens: number
        inputTokens: number
        outputTokens: number
        cacheReadTokens: number
        reasoningTokens: number
        lastActiveAt: string
        roles: Record<TrackedRole, number>
      }
    >()

    const sessionMap = new Map<
      string,
      {
        rootSessionId: string
        projectId: string
        projectRoot: string
        calls: number
        totalTokens: number
        inputTokens: number
        outputTokens: number
        cacheReadTokens: number
        reasoningTokens: number
        lastActiveAt: string
        roles: Record<TrackedRole, number>
        models: Set<string>
      }
    >()

    for (const row of rows) {
      const role = String(row.role) as TrackedRole
      const tier = String(row.tier) as TrackedTier
      const provider = String(row.provider)
      const model = String(row.model)
      const routeLabel = `${provider}/${model}`
      const projectId = String(row.project_id)
      const projectRoot = String(row.project_root)
      const rootSessionId = String(row.root_session_id)
      const createdAt = String(row.created_at)

      const inp = Number(row.input_tokens)
      const out = Number(row.output_tokens)
      const cr = Number(row.cache_read_tokens)
      const cw = Number(row.cache_write_tokens)
      const reas = Number(row.reasoning_tokens)
      const tot = Number(row.total_tokens)

      totalCalls += 1
      totalInput += inp
      totalOutput += out
      totalCacheRead += cr
      totalCacheWrite += cw
      totalReasoning += reas
      totalTokens += tot

      const rAgg = roleMap.get(role)
      if (rAgg) {
        rAgg.calls += 1
        rAgg.inputTokens += inp
        rAgg.outputTokens += out
        rAgg.cacheReadTokens += cr
        rAgg.cacheWriteTokens += cw
        rAgg.reasoningTokens += reas
        rAgg.totalTokens += tot
        if (tier === 'helper') rAgg.helperTokens += tot
        else rAgg.primaryTokens += tot
        rAgg.modelTotals.set(routeLabel, (rAgg.modelTotals.get(routeLabel) ?? 0) + tot)
      }

      const rtAgg = roleTierMap.get(`${role}:${tier}`)
      if (rtAgg) {
        rtAgg.calls += 1
        rtAgg.inputTokens += inp
        rtAgg.outputTokens += out
        rtAgg.cacheReadTokens += cr
        rtAgg.cacheWriteTokens += cw
        rtAgg.reasoningTokens += reas
        rtAgg.totalTokens += tot
      }

      const mAgg = modelMap.get(routeLabel) ?? {
        provider,
        model,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      }
      mAgg.calls += 1
      mAgg.inputTokens += inp
      mAgg.outputTokens += out
      mAgg.cacheReadTokens += cr
      mAgg.cacheWriteTokens += cw
      mAgg.reasoningTokens += reas
      mAgg.totalTokens += tot
      modelMap.set(routeLabel, mAgg)

      const pAgg = projectMap.get(projectId) ?? {
        projectId,
        projectRoot,
        calls: 0,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        reasoningTokens: 0,
        lastActiveAt: createdAt,
        roles: { lead: 0, spec: 0, dev: 0, drift: 0 },
      }
      pAgg.calls += 1
      pAgg.totalTokens += tot
      pAgg.inputTokens += inp
      pAgg.outputTokens += out
      pAgg.cacheReadTokens += cr
      pAgg.reasoningTokens += reas
      if (createdAt > pAgg.lastActiveAt) pAgg.lastActiveAt = createdAt
      pAgg.roles[role] += tot
      projectMap.set(projectId, pAgg)

      const sAgg = sessionMap.get(rootSessionId) ?? {
        rootSessionId,
        projectId,
        projectRoot,
        calls: 0,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        reasoningTokens: 0,
        lastActiveAt: createdAt,
        roles: { lead: 0, spec: 0, dev: 0, drift: 0 },
        models: new Set<string>(),
      }
      sAgg.calls += 1
      sAgg.totalTokens += tot
      sAgg.inputTokens += inp
      sAgg.outputTokens += out
      sAgg.cacheReadTokens += cr
      sAgg.reasoningTokens += reas
      if (createdAt > sAgg.lastActiveAt) sAgg.lastActiveAt = createdAt
      sAgg.roles[role] += tot
      sAgg.models.add(routeLabel)
      sessionMap.set(rootSessionId, sAgg)
    }

    const byRole: RoleUsageBreakdown[] = TRACKED_ROLES.map((role) => {
      const a = roleMap.get(role)!
      let topModel: string | null = null
      let topVal = -1
      for (const [m, v] of a.modelTotals) {
        if (v > topVal) {
          topVal = v
          topModel = m
        }
      }
      return {
        role,
        calls: a.calls,
        inputTokens: a.inputTokens,
        outputTokens: a.outputTokens,
        cacheReadTokens: a.cacheReadTokens,
        cacheWriteTokens: a.cacheWriteTokens,
        reasoningTokens: a.reasoningTokens,
        totalTokens: a.totalTokens,
        primaryTokens: a.primaryTokens,
        helperTokens: a.helperTokens,
        sharePct: roundPct(a.totalTokens, totalTokens),
        topModel,
      }
    })

    const byRoleTier: RoleTierUsageBreakdown[] = TRACKED_ROLE_TIERS.map(({ role, tier }) => {
      const a = roleTierMap.get(`${role}:${tier}`)!
      return {
        role: a.role,
        tier: a.tier,
        calls: a.calls,
        inputTokens: a.inputTokens,
        outputTokens: a.outputTokens,
        cacheReadTokens: a.cacheReadTokens,
        cacheWriteTokens: a.cacheWriteTokens,
        reasoningTokens: a.reasoningTokens,
        totalTokens: a.totalTokens,
        sharePct: roundPct(a.totalTokens, totalTokens),
      }
    })

    const byModel: ModelUsageBreakdown[] = [...modelMap.values()]
      .sort((a, b) => b.totalTokens - a.totalTokens || a.model.localeCompare(b.model))
      .map((m) => ({
        ...m,
        sharePct: roundPct(m.totalTokens, totalTokens),
      }))

    const byProject: ProjectUsageBreakdown[] = [...projectMap.values()]
      .sort((a, b) => b.totalTokens - a.totalTokens)
      .map((p) => ({
        projectId: p.projectId,
        projectRoot: p.projectRoot,
        projectName: projectNameFromRoot(p.projectRoot),
        calls: p.calls,
        totalTokens: p.totalTokens,
        inputTokens: p.inputTokens,
        outputTokens: p.outputTokens,
        cacheReadTokens: p.cacheReadTokens,
        reasoningTokens: p.reasoningTokens,
        sharePct: roundPct(p.totalTokens, totalTokens),
        lastActiveAt: p.lastActiveAt,
        roles: p.roles,
      }))

    const bySession: SessionUsageBreakdown[] = [...sessionMap.values()]
      .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))
      .slice(0, 100)
      .map((s) => ({
        rootSessionId: s.rootSessionId,
        projectId: s.projectId,
        projectRoot: s.projectRoot,
        projectName: projectNameFromRoot(s.projectRoot),
        calls: s.calls,
        totalTokens: s.totalTokens,
        inputTokens: s.inputTokens,
        outputTokens: s.outputTokens,
        cacheReadTokens: s.cacheReadTokens,
        reasoningTokens: s.reasoningTokens,
        sharePct: roundPct(s.totalTokens, totalTokens),
        lastActiveAt: s.lastActiveAt,
        roles: s.roles,
        models: [...s.models],
      }))

    const inputDenominator = totalInput + totalCacheRead + totalCacheWrite

    return {
      range,
      projectIdFilter,
      generatedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
      totals: {
        calls: totalCalls,
        inputTokens: totalInput,
        outputTokens: totalOutput,
        cacheReadTokens: totalCacheRead,
        cacheWriteTokens: totalCacheWrite,
        reasoningTokens: totalReasoning,
        totalTokens,
        cacheHitRate: roundPct(totalCacheRead, inputDenominator),
      },
      byRole,
      byRoleTier,
      byModel,
      byProject,
      bySession,
    }
  }
}

interface RawSessionEvent {
  readonly type?: string
  readonly seq?: number
  readonly data?: {
    readonly usage?: {
      readonly inputTokens?: number
      readonly outputTokens?: number
      readonly cacheReadTokens?: number
      readonly cacheWriteTokens?: number
      readonly reasoningTokens?: number
    }
  }
}

export function attachUsageListener(
  ctx: DshPluginContext,
  getStorage: () => StateDatabase,
): () => void {
  if (typeof ctx.on !== 'function') return () => {}

  return ctx.on('session/event', (sessionArg, eventArg) => {
    try {
      const session = sessionArg as DshAgentSession | undefined
      const event = eventArg as RawSessionEvent | undefined
      if (!session || !event || event.type !== 'assistant/message') return
      const usage = event.data?.usage
      if (!usage || typeof usage.inputTokens !== 'number' || typeof usage.outputTokens !== 'number') return

      const db = getStorage()
      const analytics = new UsageAnalyticsService(db)
      const lineage = analytics.getLineage(session.id)
      const parentLineage = session.header.parentSession ? analytics.getLineage(session.header.parentSession) : null

      let role: TrackedRole = lineage?.role ?? 'lead'
      let tier: TrackedTier = lineage?.tier ?? 'primary'
      if (!lineage) {
        if (session.header.agentPreset === 'sdd-drift-readonly') {
          role = 'drift'
          tier = 'primary'
        } else if (parentLineage && (parentLineage.role === 'spec' || parentLineage.role === 'dev')) {
          // Fallback attribution for child agents spawned via generic subagent tool directly by a role agent
          role = parentLineage.role
          tier = 'helper'
        }
      }

      const rootSessionId =
        lineage?.rootSessionId ?? parentLineage?.rootSessionId ?? session.header.parentSession ?? session.id

      const wdService = resolveHostService(ctx, 'workingDirectory')
      const projectRoot =
        lineage?.projectRoot ||
        (wdService ? wdService.get(session) : undefined) ||
        session.header.cwd ||
        process.cwd()

      const reqConfig = session.requestHeader?.()?.config
      const provider = reqConfig?.provider ?? lineage?.provider ?? 'unknown'
      const model = reqConfig?.model ?? lineage?.model ?? 'unknown'
      const eventSeq = typeof event.seq === 'number' && Number.isInteger(event.seq) ? event.seq : 0

      analytics.recordUsageEvent({
        sessionId: session.id,
        eventSeq,
        rootSessionId,
        projectRoot,
        role,
        tier,
        provider,
        model,
        usage: {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheReadTokens,
          cacheWriteTokens: usage.cacheWriteTokens,
          reasoningTokens: usage.reasoningTokens,
        },
      })
    } catch {
      // Usage telemetry must never disrupt the agent loop.
    }
  })
}
