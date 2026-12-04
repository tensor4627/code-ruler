import { evaluateCaseReadiness, evaluateHotfixAudit, type AuthorizationEvidence, type HotfixChangeRecord } from '../audit/engine.ts'
import { CaseService } from '../cases/service.ts'
import { ProposalService } from '../proposals/service.ts'
import type { StateDatabase } from '../storage/db.ts'
import { resolveHostService, type DshAgentLike, type DshPluginContext, type DshToolDefinition } from './dsh-types.ts'

function resolveBindingFromExec(ctx: DshPluginContext, agentRaw: unknown): { projectRoot: string; worktreeRoot: string } {
  const agent = agentRaw as DshAgentLike | undefined
  const wdService = resolveHostService(ctx, 'workingDirectory')
  const cwd =
    (agent?.session && wdService?.get(agent.session)) ||
    agent?.session?.header?.cwd ||
    process.cwd()
  return { projectRoot: cwd, worktreeRoot: cwd }
}

function renderJsonText(_args: unknown, value: unknown): Array<{ readonly type: 'text'; readonly text: string }> {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

/**
 * Register non-authorizing agent tools.
 * IMPORTANT: `decide` and `applyApproved` are NEVER exposed as model tools.
 */
export function registerSddTools(ctx: DshPluginContext, getStorage: () => StateDatabase): () => void {
  const tools = resolveHostService(ctx, 'tools')
  if (!tools) return () => {}

  const defs: DshToolDefinition[] = [
    {
      name: 'sdd_status',
      description: 'Read current spec-dev-drift proposal and case summary for the bound workspace.',
      parameters: {
        type: 'object',
        properties: {
          proposalId: { type: 'string' },
          revision: { type: 'integer' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: renderJsonText,
      },
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const args = (rawArgs ?? {}) as { proposalId?: string; revision?: number }
        const binding = resolveBindingFromExec(ctx, exec.agent)
        const db = getStorage()
        const proposals = new ProposalService(db)
        const cases = new CaseService(db)
        if (args.proposalId) {
          return {
            review: proposals.getReview({ ...binding, proposalId: args.proposalId, revision: args.revision }),
          }
        }
        return {
          proposals: proposals.listProposals(binding),
          cases: cases.findCases({ projectRoot: binding.projectRoot }),
        }
      },
    },
    {
      name: 'sdd_propose',
      description: 'Create or revise a specification proposal draft without modifying formal workspace files.',
      parameters: {
        type: 'object',
        properties: {
          proposalId: { type: 'string' },
          title: { type: 'string' },
          rationale: { type: 'string' },
          evidenceVersion: { type: 'string' },
          changes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string' },
                afterText: { type: ['string', 'null'] },
              },
              required: ['path', 'afterText'],
            },
          },
        },
        required: ['rationale', 'evidenceVersion', 'changes'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: renderJsonText,
      },
      async execute(rawArgs, exec) {
        const args = rawArgs as {
          proposalId?: string
          title?: string
          rationale: string
          evidenceVersion: string
          changes: Array<{ path: string; afterText: string | null }>
        }
        const binding = resolveBindingFromExec(ctx, exec.agent)
        const proposals = new ProposalService(getStorage())
        if (args.proposalId && proposals.hasProposal(binding, args.proposalId)) {
          return proposals.reviseProposal({
            ...binding,
            proposalId: args.proposalId,
            rationale: args.rationale,
            evidenceVersion: args.evidenceVersion,
            changes: args.changes,
            requestReviewNow: false,
          })
        }
        return proposals.createProposal({
          ...binding,
          proposalId: args.proposalId,
          title: args.title || 'Specification proposal',
          rationale: args.rationale,
          evidenceVersion: args.evidenceVersion,
          changes: args.changes,
          requestReviewNow: false,
        })
      },
    },
    {
      name: 'sdd_request_review',
      description: 'Transition a draft proposal revision to pending_review and return its ReviewView digest.',
      parameters: {
        type: 'object',
        properties: {
          proposalId: { type: 'string' },
          revision: { type: 'integer' },
        },
        required: ['proposalId'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: renderJsonText,
      },
      async execute(rawArgs, exec) {
        const args = rawArgs as { proposalId: string; revision?: number }
        const binding = resolveBindingFromExec(ctx, exec.agent)
        return new ProposalService(getStorage()).requestReview({ ...binding, ...args })
      },
    },
    {
      name: 'sdd_record_case',
      description: 'Record an OBSERVING case from user-commissioned tweak evidence with source deduplication.',
      parameters: {
        type: 'object',
        properties: {
          caseId: { type: 'string' },
          sourceEvent: { type: 'string' },
          changeId: { type: 'string' },
          sourceType: { type: 'string' },
          intent: { type: 'string' },
          diffRef: { type: 'string' },
          anchors: { type: 'object' },
          scope: { type: 'object' },
        },
        required: ['caseId', 'sourceEvent', 'changeId', 'sourceType', 'intent', 'diffRef'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: renderJsonText,
      },
      async execute(rawArgs, exec) {
        const args = rawArgs as {
          caseId: string
          sourceEvent: string
          changeId: string
          sourceType: string
          intent: string
          diffRef: string
          anchors?: Record<string, unknown>
          scope?: Record<string, unknown>
        }
        const binding = resolveBindingFromExec(ctx, exec.agent)
        return new CaseService(getStorage()).recordCase({
          ...binding,
          caseId: args.caseId,
          source: {
            sourceEvent: args.sourceEvent,
            changeId: args.changeId,
            sourceType: args.sourceType,
          },
          intent: args.intent,
          diffRef: args.diffRef,
          anchors: args.anchors ?? {},
          scope: args.scope ?? {},
        })
      },
    },
    {
      name: 'sdd_query_cases',
      description: 'Query recorded cases and active scoped precedents (read-only).',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['OBSERVING', 'EXEMPT', 'GRADUATED'] },
          clauseRef: { type: 'string' },
          targetObject: { type: 'string' },
          operation: { type: 'string' },
          at: { type: 'string' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: renderJsonText,
      },
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const args = (rawArgs ?? {}) as {
          status?: 'OBSERVING' | 'EXEMPT' | 'GRADUATED'
          clauseRef?: string
          targetObject?: string
          operation?: string
          at?: string
        }
        if (args.at !== undefined && Number.isNaN(Date.parse(args.at))) {
          return {
            ok: false,
            error: 'INVALID_TIMESTAMP',
            message: `Invalid timestamp 'at': ${args.at}`,
          }
        }
        const binding = resolveBindingFromExec(ctx, exec.agent)
        const cases = new CaseService(getStorage())
        const caseList = cases.findCases({
          projectRoot: binding.projectRoot,
          status: args.status,
          clauseRef: args.clauseRef,
        })
        const precedents =
          args.targetObject && args.operation && args.at
            ? cases.findPrecedents({
                projectRoot: binding.projectRoot,
                targetObject: args.targetObject,
                operation: args.operation,
                at: args.at,
              })
            : []
        return { cases: caseList, precedents }
      },
    },
    {
      name: 'sdd_submit_audit',
      description: 'Submit read-only Drift audit findings (hotfix attribution or CASE_READY candidate evaluation).',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['hotfix', 'case_ready'] },
          change: { type: 'object' },
          authorization: { type: ['object', 'null'] },
          targetObject: { type: 'string' },
          operation: { type: 'string' },
          commonConstraint: { type: 'string' },
        },
        required: ['mode'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: renderJsonText,
      },
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const args = rawArgs as {
          mode: 'hotfix' | 'case_ready'
          change?: HotfixChangeRecord
          authorization?: AuthorizationEvidence | null
          targetObject?: string
          operation?: string
          commonConstraint?: string
        }
        const binding = resolveBindingFromExec(ctx, exec.agent)
        const cases = new CaseService(getStorage())
        if (args.mode === 'case_ready') {
          return evaluateCaseReadiness({
            cases: cases.findCases({ projectRoot: binding.projectRoot }),
            commonConstraint: args.commonConstraint ?? '',
          })
        }
        if (!args.change) {
          return {
            ok: false,
            error: 'MISSING_CHANGE',
            message: 'sdd_submit_audit mode=hotfix requires change record.',
          }
        }
        if (typeof args.change.observedAt !== 'string' || Number.isNaN(Date.parse(args.change.observedAt))) {
          return {
            ok: false,
            error: 'INVALID_OBSERVED_AT',
            message: `Invalid change.observedAt timestamp: ${String(args.change.observedAt)}`,
          }
        }
        const precedents =
          args.targetObject && args.operation
            ? cases.findPrecedents({
                projectRoot: binding.projectRoot,
                targetObject: args.targetObject,
                operation: args.operation,
                at: args.change.observedAt,
              })
            : []
        return evaluateHotfixAudit({
          change: args.change,
          authorization: args.authorization ?? null,
          activePrecedents: precedents,
          targetObject: args.targetObject,
          operation: args.operation,
        })
      },
    },
  ]

  const disposers = defs.map((def) => tools.register(def))
  return () => {
    for (const dispose of disposers) dispose()
  }
}
