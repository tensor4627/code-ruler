import { UsageAnalyticsService } from '../analytics/usage.ts'
import { loadProjectConfig } from '../config/project-config.ts'
import { RoleSettingsService } from '../config/role-settings.ts'
import { resolveRoleModel, type ModelRoute, type SddRole } from '../roles/model-policy.ts'
import type { StateDatabase } from '../storage/db.ts'
import { getReviewFocus } from './review-focus.ts'
import {
  resolveHostService,
  type DshAgentLike,
  type DshPluginContext,
  type DshToolDefinition,
} from './dsh-types.ts'

const VALID_ROLES = new Set<SddRole>(['spec', 'dev', 'drift'])

interface DispatchContextRecord {
  readonly role: SddRole
  readonly tier: 'primary' | 'helper'
  readonly rootSessionId: string
  readonly projectRoot: string
}

function resolveProjectRoot(ctx: DshPluginContext, agent: DshAgentLike | undefined): string {
  const wdService = resolveHostService(ctx, 'workingDirectory')
  return (
    (agent?.session && wdService?.get(agent.session)) ||
    agent?.session?.header?.cwd ||
    process.cwd()
  )
}

function resolveParentRoute(agent: DshAgentLike | undefined): ModelRoute {
  const headerCfg = agent?.session?.requestHeader?.()?.config
  if (headerCfg?.provider && headerCfg?.model) {
    return {
      provider: headerCfg.provider,
      model: headerCfg.model,
      ...(headerCfg.reasoningEffort ? { reasoningEffort: headerCfg.reasoningEffort } : {}),
    }
  }
  const current = agent?.model?.current?.()
  if (current?.provider && current?.model) {
    return {
      provider: current.provider,
      model: current.model,
      ...(current.reasoningEffort ? { reasoningEffort: current.reasoningEffort } : {}),
    }
  }
  if (agent?.options?.provider && agent?.options?.model) {
    return {
      provider: agent.options.provider,
      model: agent.options.model,
      ...(agent.options.reasoningEffort ? { reasoningEffort: agent.options.reasoningEffort } : {}),
    }
  }
  return { provider: 'parent', model: 'inherit' }
}

function formatRoleSummary(label: string, ov: { readonly profileUserOverride?: { readonly mode?: string; readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string }; readonly projectUserOverride?: { readonly mode?: string; readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string } }): string {
  const chosen = ov.projectUserOverride ?? ov.profileUserOverride
  if (!chosen || chosen.mode === 'inherit' || !chosen.provider || !chosen.model) {
    return `${label}: inherit`
  }
  const eff = chosen.reasoningEffort ? ` (${chosen.reasoningEffort})` : ''
  return `${label}: ${chosen.provider}/${chosen.model}${eff}`
}

function renderRootDirective(db: StateDatabase, projectRoot: string): string {
  const settings = new RoleSettingsService(db)
  const prefs = settings.getRuntimePreferences()
  if (!prefs.autoDispatchEnabled) return ''

  const cfgRes = loadProjectConfig(projectRoot)
  const auditOn = cfgRes.ok && cfgRes.configured ? cfgRes.config.auditOn : prefs.auditOn
  const lines = [
    '# CodeRuler 自动角色派发已启用',
    '请根据当前任务性质，使用 `sdd_dispatch` 工具自动委派给对应角色子代理，避免在主会话中直接堆积细节：',
    `- **仅局部修 bug（不改规范/公开契约/权限边界）**：\`sdd_dispatch(role="dev", mode="role", ...)\`（最多并行 ${prefs.maxParallelDev} 个互不重叠文件范围的 Dev 子代理）。`,
    '- **需要新增或变更行为 / 规范条款**：先派 `sdd_dispatch(role="spec", mode="role", ...)` 起草最小提案（`sdd_propose` + `sdd_request_review`），提醒用户用 `/sdd review` 审批应用后再派 `dev` 实现。',
    `- **独立审计 / 契约偏差核查 / 触发 auditOn ([${auditOn.join(', ') || 'none'}])**：派 \`sdd_dispatch(role="drift", mode="role", ...)\`（在隔离只读预设 \`sdd-drift-readonly\` 下运行）。`,
    `- **模型配置摘要**：Spec=${formatRoleSummary('primary', settings.getEffectiveOverrides(projectRoot, 'spec'))} | Dev=${formatRoleSummary('primary', settings.getEffectiveOverrides(projectRoot, 'dev'))} | Drift=${formatRoleSummary('primary', settings.getEffectiveOverrides(projectRoot, 'drift'))}；下级子代理=${prefs.allowRoleSubagents ? '允许（2层）' : '已关闭（1层）'}。`,
  ]
  return lines.join('\n')
}

function renderRoleDirective(db: StateDatabase, role: SddRole, tier: 'primary' | 'helper', projectRoot: string): string {
  const settings = new RoleSettingsService(db)
  const prefs = settings.getRuntimePreferences()
  if (role === 'drift') {
    return [
      '# CodeRuler 角色身份：Drift（独立只读审计）',
      '请严格遵循 `sdd-drift` 与 `GOVERNANCE.md`，仅基于只读证据与 `sdd_status` / `sdd_query_cases` / `sdd_submit_audit` 输出带行号锚点的审计报告。禁止修改工作区文件或派生子代理。',
    ].join('\n')
  }
  if (tier === 'helper') {
    return [
      `# CodeRuler 下级子代理（归属角色：${role}）`,
      '请聚焦父角色分配的最小职责边界完成研究或实现，勿擅自超越文件范围，完成后直接返回可核查结果与验证输出。',
    ].join('\n')
  }
  const helperSummary = prefs.allowRoleSubagents
    ? `如任务可拆分为独立的调研或文件互不重叠的子模块，可调用 \`sdd_dispatch(role="${role}", mode="helper", ...)\` 派生下级子代理（模型：${formatRoleSummary('helper', settings.getEffectiveSubagentOverrides(projectRoot, role))}）。`
    : '当前配置已关闭角色下级子代理派生，请在当前角色会话内直接完成工作。'
  return [
    `# CodeRuler 角色身份：${role === 'spec' ? 'Spec（规范起草）' : 'Dev（开发实施）'}`,
    `请先加载并遵循内置技能 \`sdd-${role}\` 与共享治理规程 \`GOVERNANCE.md\`。`,
    helperSummary,
  ].join('\n')
}

function buildRolePrompt(
  role: SddRole,
  tier: 'primary' | 'helper',
  userPrompt: string,
  projectRoot: string,
  auditOn: readonly string[],
  allowRoleSubagents: boolean,
): string {
  const header =
    tier === 'helper'
      ? `[CodeRuler 下级子代理 · 归属 ${role}]\n工作区: ${projectRoot}\n请完成以下限定范围内的子任务，并汇报可复查证据与结果。`
      : role === 'spec'
        ? `[CodeRuler Spec 角色]\n工作区: ${projectRoot}\n请遵循内置技能 sdd-spec 与 GOVERNANCE.md。使用 sdd_propose / sdd_request_review 起草提案，不要直接修改受保护的正式规范。auditOn=${JSON.stringify(auditOn)}；${allowRoleSubagents ? '可按需调用 sdd_dispatch(role="spec", mode="helper") 派生下级子代理。' : '请直接在本会话完成。'}`
        : role === 'dev'
          ? `[CodeRuler Dev 角色]\n工作区: ${projectRoot}\n请遵循内置技能 sdd-dev 与 GOVERNANCE.md。在既定契约与文件边界内实施并验证；发现契约缺失请记录或交 Spec；${allowRoleSubagents ? '文件互不重叠时可调用 sdd_dispatch(role="dev", mode="helper") 派生下级子代理。' : '请直接在本会话完成。'}`
          : `[CodeRuler Drift 独立只读审计]\n工作区: ${projectRoot}\n请遵循内置技能 sdd-drift 与 GOVERNANCE.md。你处于只读隔离预设中，仅可使用 read/glob/grep 与 sdd_status/sdd_query_cases/sdd_submit_audit 提交审计结论。`
  return `${header}\n\n---\n\n${userPrompt}`
}

export function registerAutoDispatch(
  ctx: DshPluginContext,
  getStorage: () => StateDatabase,
): () => void {
  const disposers: Array<() => void> = []
  const activeRoleByAgentId = new Map<string, DispatchContextRecord>()

  const lookupCallerContext = (agent: DshAgentLike | undefined): {
    readonly depth: number
    readonly record: DispatchContextRecord | null
  } => {
    if (!agent) return { depth: 0, record: null }
    const mem = activeRoleByAgentId.get(agent.id)
    const db = getStorage()
    const analytics = new UsageAnalyticsService(db)
    const dbLineage = agent.session?.id ? analytics.getLineage(agent.session.id) : null
    let record: DispatchContextRecord | null = mem ?? null
    if (!record && dbLineage && dbLineage.role !== 'lead') {
      record = {
        role: dbLineage.role,
        tier: dbLineage.tier,
        rootSessionId: dbLineage.rootSessionId,
        projectRoot: dbLineage.projectRoot,
      }
    } else if (!record && agent.session?.header?.agentPreset === 'sdd-drift-readonly') {
      record = {
        role: 'drift',
        tier: 'primary',
        rootSessionId: agent.session.header.parentSession ?? agent.session.id,
        projectRoot: resolveProjectRoot(ctx, agent),
      }
    }

    const depth = Math.max(
      agent.options?.subagentDepth ?? 0,
      agent.session?.header?.delegationDepth ?? 0,
      record ? (record.tier === 'helper' ? 2 : 1) : 0,
    )
    return { depth, record }
  }

  // 1. Dynamic System Prompt section (emits '' when disabled -> 0 overhead)
  const attachSystemPrompt = (spCtx: DshPluginContext): void | (() => void) => {
    const sp = resolveHostService(spCtx, 'systemPrompt')
    if (!sp) return undefined
    const order = sp.getSectionOrder?.('PLAN_POLICY') ? sp.getSectionOrder('PLAN_POLICY') + 50 : 550
    return sp.section({
      name: 'spec-dev-drift:auto-dispatch',
      order,
      interpolate: false,
      text: (assembleCtx) => {
        try {
          const agent =
            assembleCtx.agent ??
            (typeof assembleCtx.scope === 'string' ? resolveHostService(ctx, 'agents')?.get(assembleCtx.scope) : undefined)
          const db = getStorage()
          const { depth, record } = lookupCallerContext(agent)
          if (record) {
            return renderRoleDirective(db, record.role, depth >= 2 ? 'helper' : record.tier, record.projectRoot)
          }
          if (depth > 0) return ''
          const projectRoot = resolveProjectRoot(ctx, agent)
          const reviewHelp = getReviewFocus(agent?.session?.id)
            ? '用户在 CodeRuler 审阅对话框里用数字引用修改处时，用 sdd_review_markers(numbers=[…]) 解析当前提案中的选区，并将最小引用传给 Spec。'
            : ''
          return [renderRootDirective(db, projectRoot), reviewHelp].filter(Boolean).join('\n')
        } catch {
          return ''
        }
      },
    })
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['systemPrompt'], (spCtx) => attachSystemPrompt(spCtx))
  } else if (resolveHostService(ctx, 'systemPrompt')) {
    const d = attachSystemPrompt(ctx)
    if (d) disposers.push(d)
  }

  // 2. Register sdd_dispatch tool when BOTH tools and subagents are mounted
  const attachDispatchTool = (targetCtx: DshPluginContext): void | (() => void) => {
    const tools = resolveHostService(targetCtx, 'tools')
    const subagents = resolveHostService(targetCtx, 'subagents')
    if (!tools || !subagents) return undefined

    const def: DshToolDefinition = {
      name: 'sdd_dispatch',
      description:
        'Dispatch a task to a Spec / Dev / Drift role subagent (level 1) or a role helper subagent (level 2), applying CodeRuler per-role and sub-subagent model settings.',
      parameters: {
        type: 'object',
        properties: {
          role: {
            type: 'string',
            enum: ['spec', 'dev', 'drift'],
            description: 'Target governance role: spec (draft proposal), dev (implement/fix), or drift (read-only audit).',
          },
          description: {
            type: 'string',
            description: 'Short 3-6 word summary of the delegated subtask.',
          },
          prompt: {
            type: 'string',
            description: 'Self-contained task brief with workspace context, relevant clauses/files, and expected output.',
          },
          mode: {
            type: 'string',
            enum: ['role', 'helper'],
            description: 'Dispatch tier: role (from root agent) or helper (from depth-1 spec/dev agent). Omit to auto-detect.',
          },
          name: {
            type: 'string',
            description: 'Optional short subagent identifier (lowercase letters, digits, hyphens).',
          },
          cwd: {
            type: 'string',
            description: 'Optional working directory override; defaults to current workspace.',
          },
        },
        required: ['role', 'description', 'prompt'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const args = rawArgs as {
          role: SddRole
          description: string
          prompt: string
          mode?: 'role' | 'helper'
          name?: string
          cwd?: string
        }
        if (!VALID_ROLES.has(args.role)) {
          return { ok: false, error: 'INVALID_ROLE', message: `Invalid role "${String(args.role)}". Expected spec, dev, or drift.` }
        }
        const parentAgent = exec.agent as DshAgentLike | undefined
        if (!parentAgent) {
          return { ok: false, error: 'NO_CALLER_AGENT', message: 'sdd_dispatch requires a live calling agent.' }
        }

        const caller = lookupCallerContext(parentAgent)
        if (caller.record?.role === 'drift') {
          return {
            ok: false,
            error: 'DRIFT_READONLY_DENIED',
            message: 'Drift read-only auditor cannot delegate subagents.',
          }
        }
        if (caller.depth >= 2) {
          return {
            ok: false,
            error: 'MAX_DEPTH_EXCEEDED',
            message: `Maximum subagent nesting depth (2) reached at depth ${caller.depth}. Carry out this work directly.`,
          }
        }

        const effectiveTier: 'primary' | 'helper' = caller.depth === 1 ? 'helper' : 'primary'
        const effectiveRole: SddRole = effectiveTier === 'helper' && caller.record ? caller.record.role : args.role
        if (effectiveTier === 'primary' && args.mode === 'helper') {
          // Root agent requested a role directly; keep primary tier cleanly.
        }

        const db = getStorage()
        const settings = new RoleSettingsService(db)
        const prefs = settings.getRuntimePreferences()
        if (effectiveTier === 'helper' && !prefs.allowRoleSubagents) {
          return {
            ok: false,
            error: 'ROLE_SUBAGENT_DISABLED',
            message: 'Role sub-subagent delegation (depth 2) is disabled in CodeRuler settings.',
          }
        }

        const projectRoot = resolveProjectRoot(ctx, parentAgent)
        const parentRoute = resolveParentRoute(parentAgent)
        const overrides =
          effectiveTier === 'helper'
            ? settings.getEffectiveSubagentOverrides(projectRoot, effectiveRole)
            : settings.getEffectiveOverrides(projectRoot, effectiveRole)

        const configuredCandidate = overrides.projectUserOverride ?? overrides.profileUserOverride
        const allowedRoutes: Array<{ readonly provider: string; readonly model: string }> = [
          { provider: parentRoute.provider, model: parentRoute.model },
        ]
        if (
          configuredCandidate?.mode !== 'inherit' &&
          configuredCandidate?.provider &&
          configuredCandidate?.model
        ) {
          allowedRoutes.push({
            provider: configuredCandidate.provider,
            model: configuredCandidate.model,
          })
        }

        const resolvedRoute = resolveRoleModel({
          role: effectiveRole,
          parentRoute,
          sessionPolicy: { allowedRoutes },
          ...overrides,
        })
        if (!resolvedRoute.ok) {
          return {
            ok: false,
            error: resolvedRoute.code,
            message: resolvedRoute.message,
            suggestedFixes: resolvedRoute.suggestedFixes,
          }
        }

        const llm = resolveHostService(ctx, 'llm')
        if (!resolvedRoute.omitOverrideParams && llm?.resolveCallConfig) {
          try {
            await llm.resolveCallConfig(
              {
                provider: resolvedRoute.effective.provider,
                model: resolvedRoute.effective.model,
                ...(resolvedRoute.effective.reasoningEffort
                  ? { reasoningEffort: resolvedRoute.effective.reasoningEffort }
                  : {}),
              },
              exec.signal,
            )
          } catch (error) {
            return {
              ok: false,
              error: 'MODEL_PREFLIGHT_FAILED',
              message: `Configured ${effectiveRole} (${effectiveTier}) route ${resolvedRoute.effective.provider}/${resolvedRoute.effective.model} failed preflight: ${error instanceof Error ? error.message : String(error)}`,
            }
          }
        }

        const cfgRes = loadProjectConfig(projectRoot)
        const auditOn = cfgRes.ok && cfgRes.configured ? cfgRes.config.auditOn : prefs.auditOn
        const enrichedPrompt = buildRolePrompt(
          effectiveRole,
          effectiveTier,
          args.prompt,
          projectRoot,
          auditOn,
          prefs.allowRoleSubagents,
        )

        const maxDepth = effectiveRole === 'drift' ? 1 : prefs.allowRoleSubagents ? 2 : 1
        const agentPreset =
          effectiveRole === 'drift' && effectiveTier === 'primary' ? 'sdd-drift-readonly' : undefined

        const activation = await subagents.startActivation({
          provider: 'spawn',
          label: args.description,
          ...(args.name ? { name: args.name } : {}),
          ...(args.cwd ? { cwd: args.cwd } : {}),
          ...(agentPreset ? { agentPreset } : {}),
          maxDepth,
          delivery: 'parent',
          parent: parentAgent,
          signal: exec.signal,
          prompt: [{ type: 'text', text: enrichedPrompt }],
          ...(resolvedRoute.omitOverrideParams
            ? {}
            : {
                agentOptions: {
                  provider: resolvedRoute.effective.provider,
                  model: resolvedRoute.effective.model,
                  ...(resolvedRoute.effective.reasoningEffort
                    ? { reasoningEffort: resolvedRoute.effective.reasoningEffort }
                    : {}),
                },
              }),
        })

        const parentSessionId = parentAgent.session?.id ?? parentAgent.id
        const rootSessionId = caller.record?.rootSessionId ?? parentAgent.session?.header?.parentSession ?? parentSessionId
        const lineageRecord: DispatchContextRecord = {
          role: effectiveRole,
          tier: effectiveTier,
          rootSessionId,
          projectRoot,
        }
        activeRoleByAgentId.set(activation.childId, lineageRecord)
        new UsageAnalyticsService(db).recordDispatchLineage({
          sessionId: activation.childId,
          rootSessionId,
          parentSessionId,
          projectRoot,
          role: effectiveRole,
          tier: effectiveTier,
          provider: resolvedRoute.effective.provider,
          model: resolvedRoute.effective.model,
        })
        void activation.result
          .catch(() => {})
          .finally(() => {
            activeRoleByAgentId.delete(activation.childId)
          })

        return {
          ok: true,
          kind: 'activation',
          role: effectiveRole,
          tier: effectiveTier,
          name: activation.name,
          childId: activation.childId,
          preset: agentPreset ?? null,
          effectiveRoute: resolvedRoute.effective,
        }
      },
    }

    return tools.register(def)
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools', 'subagents'], (targetCtx) => attachDispatchTool(targetCtx))
  } else if (resolveHostService(ctx, 'tools') && resolveHostService(ctx, 'subagents')) {
    const d = attachDispatchTool(ctx)
    if (d) disposers.push(d)
  }

  return () => {
    activeRoleByAgentId.clear()
    while (disposers.length > 0) {
      try {
        disposers.pop()?.()
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}
