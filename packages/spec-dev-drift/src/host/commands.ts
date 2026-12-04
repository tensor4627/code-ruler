import { join, resolve } from 'node:path'
import { CaseService } from '../cases/service.ts'
import { loadProjectConfig } from '../config/project-config.ts'
import { ApplyService } from '../proposals/apply.ts'
import { ProposalService, type DecisionChoice } from '../proposals/service.ts'
import { exportReviewHtml } from '../review/html-renderer.ts'
import { routeTask, type TaskKind } from '../roles/router.ts'
import type { StateDatabase } from '../storage/db.ts'
import type {
  DshAgentLike,
  DshCommandInvocation,
  DshCommandResult,
  DshPluginContext,
  DshWorkingDirectoryService,
} from './dsh-types.ts'
import { TrustedApprovalAdapter } from './trusted-approval.ts'

function resolveBindingFromInvocation(
  ctx: DshPluginContext,
  invocation: DshCommandInvocation,
): { readonly projectRoot: string; readonly worktreeRoot: string } {
  const agent = invocation.agent as DshAgentLike | undefined
  const wdService = ctx.get?.<DshWorkingDirectoryService>('workingDirectory') ?? ctx.workingDirectory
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

export function registerSddCommand(
  ctx: DshPluginContext,
  getStorage: () => StateDatabase,
  approval: TrustedApprovalAdapter,
): () => void {
  return ctx.commands.register({
    name: 'sdd',
    description: 'Spec / Dev / Drift 工作流入口（status | config | route | review）。',
    input: { hint: 'status | config | route <bugfix|spec|audit> | review <export|approve|return|reject> ...' },
    handler: async (invocation): Promise<DshCommandResult> => {
      const tokens = invocation.rawInput.trim().split(/\s+/).filter(Boolean)
      const sub = tokens[0] ?? 'status'
      const binding = resolveBindingFromInvocation(ctx, invocation)

      if (sub === 'config') {
        const cfg = loadProjectConfig(binding.projectRoot)
        return cfg.ok
          ? { kind: 'success', text: JSON.stringify({ configured: cfg.configured, config: cfg.config }) }
          : { kind: 'error', text: cfg.message }
      }

      if (sub === 'route') {
        const kindArg = tokens[1]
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

      if (sub === 'status') {
        return {
          kind: 'success',
          text: JSON.stringify({
            projectRoot: binding.projectRoot,
            proposals: proposals.listProposals(binding),
            cases: cases.findCases({ projectRoot: binding.projectRoot }),
          }),
        }
      }

      if (sub === 'review') {
        const action = tokens[1]
        const targetRaw = tokens[2]
        if (!action || !targetRaw) {
          return {
            kind: 'error',
            text: '用法: /sdd review <export|approve|return|reject> <proposalId>@<revision> [digestOrOut]',
          }
        }
        const parsedRef = parseProposalRev(targetRaw)
        if (!parsedRef) {
          return { kind: 'error', text: `无效的提案修订标识: ${targetRaw}` }
        }

        if (action === 'export') {
          const view = proposals.getReview({ ...binding, ...parsedRef })
          if (!view) {
            return { kind: 'error', text: `未找到提案 ${targetRaw}` }
          }
          const outFile = tokens[3]
            ? resolve(binding.worktreeRoot, tokens[3])
            : join(db.dbPath, '..', `review-${view.proposalId}-r${view.revision}.html`)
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
          return outcome.ok
            ? { kind: 'success', text: JSON.stringify(outcome) }
            : { kind: 'error', text: JSON.stringify(outcome) }
        }
      }

      return {
        kind: 'error',
        text: '未知子命令。支持: /sdd status | config | route | review',
      }
    },
  })
}
