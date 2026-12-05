import { dirname, join } from 'node:path'
import { UsageAnalyticsService, type UsageRange } from '../analytics/usage.ts'
import { CaseService, type CaseStatus } from '../cases/service.ts'
import { loadProjectConfig } from '../config/project-config.ts'
import { RoleSettingsService, type SettingsScope } from '../config/role-settings.ts'
import { ApplyService } from '../proposals/apply.ts'
import { ProposalService, type DecisionChoice } from '../proposals/service.ts'
import { resolveSafeWorktreePath } from '../proposals/snapshot.ts'
import type { SddRole } from '../roles/model-policy.ts'
import { routeTask, type TaskKind } from '../roles/router.ts'
import type { StateDatabase } from '../storage/db.ts'
import {
  resolveHostService,
  type DshAgentLike,
  type DshCommandInvocation,
  type DshCommandResult,
  type DshPluginContext,
} from './dsh-types.ts'
import { TrustedApprovalAdapter } from './trusted-approval.ts'

const VALID_ROLES = new Set<SddRole>(['spec', 'dev', 'drift'])
const VALID_SCOPES = new Set<SettingsScope>(['profile', 'project'])
const VALID_CASE_STATUSES = new Set<CaseStatus>(['OBSERVING', 'EXEMPT', 'GRADUATED'])

function resolveBindingFromInvocation(
  ctx: DshPluginContext,
  invocation: DshCommandInvocation,
): { readonly projectRoot: string; readonly worktreeRoot: string } {
  const agent = invocation.agent as DshAgentLike | undefined
  const wdService = resolveHostService(ctx, 'workingDirectory')
  const cwd =
    (agent?.session && wdService?.get(agent.session)) ||
    agent?.session?.header?.cwd ||
    process.cwd()
  return { projectRoot: cwd, worktreeRoot: cwd }
}

function parseProposalRev(spec: string): { readonly proposalId: string; readonly revision?: number } | null {
  const m = /^([A-Za-z0-9_-]+)(?:@(\d+))?$/.exec(spec.trim())
  if (!m) return null
  return {
    proposalId: m[1],
    revision: m[2] !== undefined ? Number.parseInt(m[2], 10) : undefined,
  }
}

function formatHelp(): string {
  return [
    '/sdd mode [on|off|status]',
    '/sdd stats [all|7d|24h]',
    '/sdd status',
    '/sdd config',
    '/sdd route <bugfix|spec|audit>',
    '/sdd cases [OBSERVING|EXEMPT|GRADUATED | clause <clauseRef>]',
    '/sdd recover',
    '/sdd settings list',
    '/sdd settings set <profile|project> <spec|dev|drift> <inherit | <provider> <model> [effort]>',
    '/sdd settings set-sub <profile|project> <spec|dev|drift> <inherit | <provider> <model> [effort]>',
    '/sdd settings clear <profile|project> <spec|dev|drift>',
    '/sdd settings clear-sub <profile|project> <spec|dev|drift>',
    '/sdd review export <proposalId>[@<revision>] [relativeOutPath]',
    '/sdd review <approve|return|reject> <proposalId>@<revision> <digestOr8Hex> [comment...]',
  ].join('\n')
}

export function registerSddCommand(
  ctx: DshPluginContext,
  getStorage: () => StateDatabase,
  approval: TrustedApprovalAdapter,
): () => void {
  return ctx.commands.register({
    name: 'sdd',
    description: 'Spec / Dev / Drift 工作流入口（mode | stats | status | config | route | cases | recover | settings | review）。',
    input: { hint: 'mode | stats | status | config | route | cases | recover | settings | review | help' },
    handler: async (invocation): Promise<DshCommandResult> => {
      const tokens = invocation.rawInput.trim().split(/\s+/).filter(Boolean)
      const sub = tokens[0] ?? 'status'
      const binding = resolveBindingFromInvocation(ctx, invocation)

      if (sub === 'help' || sub === '--help' || sub === '-h') {
        return { kind: 'success', text: formatHelp() }
      }

      if (sub === 'config') {
        const cfg = loadProjectConfig(binding.projectRoot)
        return cfg.ok
          ? { kind: 'success', text: JSON.stringify({ configured: cfg.configured, config: cfg.config }) }
          : { kind: 'error', text: cfg.message }
      }

      if (sub === 'route') {
        const kindArg = tokens[1]
        if (kindArg && kindArg !== 'audit' && kindArg !== 'spec' && kindArg !== 'bugfix') {
          return { kind: 'error', text: '用法: /sdd route <bugfix|spec|audit>' }
        }
        const taskKind: TaskKind =
          kindArg === 'audit'
            ? 'audit'
            : kindArg === 'spec'
              ? 'spec_change'
              : 'bugfix'
        const cfg = loadProjectConfig(binding.projectRoot)
        if (!cfg.ok) return { kind: 'error', text: cfg.message }
        return {
          kind: 'success',
          text: JSON.stringify(
            routeTask({
              taskKind,
              specMeaningOrScopeChange: taskKind === 'spec_change',
              projectConfig: cfg.config,
            }),
          ),
        }
      }

      const db = getStorage()
      const proposals = new ProposalService(db)
      const cases = new CaseService(db)
      const settings = new RoleSettingsService(db)

      if (sub === 'mode') {
        const arg = tokens[1] ?? 'status'
        if (arg === 'on' || arg === 'off') {
          const updated = settings.updateRuntimePreferences({ autoDispatchEnabled: arg === 'on' })
          return { kind: 'success', text: JSON.stringify({ preferences: updated }) }
        }
        if (arg === 'status') {
          return { kind: 'success', text: JSON.stringify({ preferences: settings.getRuntimePreferences() }) }
        }
        return { kind: 'error', text: '用法: /sdd mode [on|off|status]' }
      }

      if (sub === 'stats') {
        const rangeArg = tokens[1] ?? 'all'
        if (rangeArg !== 'all' && rangeArg !== '7d' && rangeArg !== '24h') {
          return { kind: 'error', text: '用法: /sdd stats [all|7d|24h]' }
        }
        const summary = new UsageAnalyticsService(db).querySummary({ range: rangeArg as UsageRange })
        return { kind: 'success', text: JSON.stringify(summary) }
      }

      if (sub === 'status') {
        return {
          kind: 'success',
          text: JSON.stringify({
            projectRoot: binding.projectRoot,
            preferences: settings.getRuntimePreferences(),
            proposals: proposals.listProposals(binding),
            cases: cases.findCases({ projectRoot: binding.projectRoot }),
            settings: settings.listSettings(binding.projectRoot),
            subagentSettings: settings.listSubagentSettings(binding.projectRoot),
          }),
        }
      }

      if (sub === 'recover') {
        const results = new ApplyService(db).recoverPending()
        const allOk = results.every((r) => r.ok)
        return {
          kind: allOk ? 'success' : 'error',
          text: JSON.stringify({ recoveredCount: results.length, results }),
        }
      }

      if (sub === 'cases') {
        const arg1 = tokens[1]
        if (!arg1) {
          return {
            kind: 'success',
            text: JSON.stringify({ cases: cases.findCases({ projectRoot: binding.projectRoot }) }),
          }
        }
        if (arg1 === 'clause') {
          const clauseRef = tokens[2]
          if (!clauseRef) {
            return { kind: 'error', text: '用法: /sdd cases clause <clauseRef>' }
          }
          return {
            kind: 'success',
            text: JSON.stringify({
              clauseRef,
              cases: cases.findCases({ projectRoot: binding.projectRoot, clauseRef }),
            }),
          }
        }
        const upper = arg1.toUpperCase() as CaseStatus
        if (!VALID_CASE_STATUSES.has(upper)) {
          return { kind: 'error', text: '用法: /sdd cases [OBSERVING|EXEMPT|GRADUATED | clause <clauseRef>]' }
        }
        return {
          kind: 'success',
          text: JSON.stringify({ cases: cases.findCases({ projectRoot: binding.projectRoot, status: upper }) }),
        }
      }

      if (sub === 'settings') {
        const action = tokens[1] ?? 'list'
        if (action === 'list') {
          return {
            kind: 'success',
            text: JSON.stringify({
              preferences: settings.getRuntimePreferences(),
              settings: settings.listSettings(binding.projectRoot),
              subagentSettings: settings.listSubagentSettings(binding.projectRoot),
            }),
          }
        }

        const scope = tokens[2] as SettingsScope | undefined
        const role = tokens[3] as SddRole | undefined
        if (!scope || !VALID_SCOPES.has(scope) || !role || !VALID_ROLES.has(role)) {
          return {
            kind: 'error',
            text: '用法: /sdd settings <list | set|set-sub <profile|project> <spec|dev|drift> <inherit | <provider> <model> [effort]> | clear|clear-sub <profile|project> <spec|dev|drift>>',
          }
        }

        if (action === 'clear' || action === 'clear-sub') {
          const isSub = action === 'clear-sub'
          const cleared =
            scope === 'profile'
              ? isSub
                ? settings.clearProfileSubagentOverride(role)
                : settings.clearProfileOverride(role)
              : isSub
                ? settings.clearProjectSubagentOverride(binding.projectRoot, role)
                : settings.clearProjectOverride(binding.projectRoot, role)
          return { kind: 'success', text: JSON.stringify({ cleared, scope, role, tier: isSub ? 'subagent' : 'primary' }) }
        }

        if (action === 'set' || action === 'set-sub') {
          const isSub = action === 'set-sub'
          const modeOrProvider = tokens[4]
          if (!modeOrProvider) {
            return {
              kind: 'error',
              text: `用法: /sdd settings ${action} <profile|project> <spec|dev|drift> <inherit | <provider> <model> [effort]>`,
            }
          }
          const override =
            modeOrProvider === 'inherit'
              ? ({ mode: 'inherit' } as const)
              : tokens[5]
                ? {
                    mode: 'explicit' as const,
                    provider: modeOrProvider,
                    model: tokens[5],
                    ...(tokens[6] ? { reasoningEffort: tokens[6] } : {}),
                  }
                : null

          if (!override) {
            return {
              kind: 'error',
              text: '必须同时提供 provider 与 model（或指定 inherit）。',
            }
          }
          const saved =
            scope === 'profile'
              ? isSub
                ? settings.setProfileSubagentOverride(role, override)
                : settings.setProfileOverride(role, override)
              : isSub
                ? settings.setProjectSubagentOverride(binding.projectRoot, role, override)
                : settings.setProjectOverride(binding.projectRoot, role, override)
          return { kind: 'success', text: JSON.stringify({ saved }) }
        }

        return {
          kind: 'error',
          text: '用法: /sdd settings <list|set|set-sub|clear|clear-sub> ...',
        }
      }

      if (sub === 'review') {
        const action = tokens[1]
        const targetRaw = tokens[2]
        if (!action || !targetRaw) {
          return {
            kind: 'error',
            text: '用法: /sdd review export <proposalId>[@<revision>] [导出路径]，或 /sdd review <approve|return|reject> <proposalId>@<revision> <8位或完整摘要> [说明]',
          }
        }
        const parsedRef = parseProposalRev(targetRaw)
        if (!parsedRef) {
          return { kind: 'error', text: `无效的提案修订标识: ${targetRaw}` }
        }

        if (action === 'export') {
          const view = proposals.getReview({ ...binding, ...parsedRef })
          if (!view) return { kind: 'error', text: `未找到提案 ${targetRaw}` }

          const { exportReviewHtml } = await import('../review/html-renderer.ts')
          let outFile = join(dirname(db.dbPath), `review-${view.proposalId}-r${view.revision}.html`)
          if (tokens[3]) {
            const safeOut = resolveSafeWorktreePath(binding.worktreeRoot, tokens[3])
            if (!safeOut.ok) {
              return { kind: 'error', text: `导出路径不安全或超出工作树范围 (${safeOut.reason}): ${safeOut.detail}` }
            }
            outFile = safeOut.absPath
          }
          exportReviewHtml(view, outFile)
          return {
            kind: 'success',
            text: JSON.stringify({
              exported: outFile,
              proposalId: view.proposalId,
              revision: view.revision,
              shortCode: view.shortCode,
              reviewDigest: view.reviewDigest,
            }),
          }
        }

        if (action === 'approve' || action === 'return' || action === 'reject') {
          const digestPrefix = tokens[3]
          if (!digestPrefix || parsedRef.revision === undefined) {
            return {
              kind: 'error',
              text: `用法: /sdd review ${action} <proposalId>@<revision> <8位或完整摘要> [说明]`,
            }
          }
          const comment = tokens.slice(4).join(' ')
          const outcome = await approval.requestAndDecide({
            ctx,
            invocation,
            proposals,
            apply: new ApplyService(db),
            binding,
            proposalId: parsedRef.proposalId,
            revision: parsedRef.revision,
            digestOrPrefix: digestPrefix,
            decision: action as DecisionChoice,
            comment,
          })
          if (!outcome.ok) {
            return { kind: 'error', text: JSON.stringify(outcome) }
          }
          const applyFailed = outcome.applyResult !== null && !outcome.applyResult.ok
          return {
            kind: applyFailed ? 'error' : 'success',
            text: JSON.stringify(outcome),
          }
        }
      }

      return {
        kind: 'error',
        text: '未知子命令。支持: /sdd status | config | route | cases | recover | settings | review | help',
      }
    },
  })
}
