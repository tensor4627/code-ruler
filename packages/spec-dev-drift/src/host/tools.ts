import { UsageAnalyticsService } from '../analytics/usage.ts'
import { evaluateCaseReadiness, evaluateHotfixAudit, type AuthorizationEvidence, type HotfixChangeRecord } from '../audit/engine.ts'
import { CaseService } from '../cases/service.ts'
import { HunkReviewService, annotationReference } from '../proposals/hunk-review.ts'
import { ProposalService } from '../proposals/service.ts'
import type { StateDatabase } from '../storage/db.ts'
import { resolveHostService, type DshAgentLike, type DshPluginContext, type DshToolDefinition } from './dsh-types.ts'
import { getReviewFocus } from './review-focus.ts'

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

function resolveReviewSessionId(db: StateDatabase, agentRaw: unknown): string | undefined {
  const session = (agentRaw as DshAgentLike | undefined)?.session
  if (!session?.id) return undefined
  const parentId = session.header?.parentSession
  const analytics = new UsageAnalyticsService(db)
  return analytics.getLineage(session.id)?.rootSessionId ??
    (parentId ? analytics.getLineage(parentId)?.rootSessionId ?? parentId : session.id)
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
      name: 'sdd_review_markers',
      description: 'Resolve numbered CodeRuler review highlights referred to by the user in chat. Read the active proposal in this session and return only the requested anchors and excerpts.',
      parameters: {
        type: 'object',
        properties: {
          proposalId: { type: 'string', description: 'Optional proposal ID. Defaults to this session’s currently viewed proposal.' },
          numbers: { type: 'array', items: { type: 'integer' }, description: 'Numbered marks as displayed in the proposal, up to 40.' },
        },
        required: ['numbers'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object' }, render: renderJsonText },
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const { proposalId, numbers } = (rawArgs ?? {}) as { proposalId?: string; numbers?: number[] }
        const db = getStorage()
        const binding = resolveBindingFromExec(ctx, exec.agent)
        const reviews = new HunkReviewService(db)
        const proposals = new ProposalService(db).listProposals(binding, 'recent')
          .filter(({ state }) => state === 'draft' || state === 'pending_review')
        const active = proposalId || getReviewFocus(resolveReviewSessionId(db, exec.agent))
        const proposal = active ? proposals.find((item) => item.proposalId === active) : proposals.length === 1 ? proposals[0] : undefined
        if (!proposal) return { markers: [], proposals: proposals.map(({ proposalId, title }) => ({ proposalId, title })) }
        const wanted = new Set(Array.isArray(numbers) ? numbers.slice(0, 40) : [])
        const annotations = reviews.listAnnotations(binding, proposal.proposalId, proposal.currentRevision)
          .filter(({ status }) => status === 'open' || status === 'queued' || status === 'processing')
        return {
          proposalId: proposal.proposalId,
          revision: proposal.currentRevision,
          markers: annotations.flatMap((item, index) => wanted.has(index + 1) ? [{
            number: index + 1,
            reference: annotationReference(item),
            quote: item.quote?.slice(0, 1600),
            ...(item.unmatched ? { unmatched: true } : {}),
          }] : []),
        }
      },
    },
    {
      name: 'sdd_status',
      description: 'Read current spec-dev-drift proposal and case summary for the bound workspace.',
      parameters: {
        type: 'object',
        properties: {
          proposalId: { type: 'string', description: 'Optional proposal ID to inspect in detail.' },
          revision: { type: 'integer', description: 'Optional proposal revision number.' },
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
          proposalId: { type: 'string', description: 'Existing proposal ID to revise, or omit to create a new proposal.' },
          title: { type: 'string', description: 'Short proposal title when creating a new proposal.' },
          rationale: { type: 'string', description: 'Why this specification change is needed.' },
          evidenceVersion: { type: 'string', description: 'Baseline/evidence version identifier.' },
          changes: {
            type: 'array',
            description: 'Proposed file changes.',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Workspace-relative file path.' },
                afterText: {
                  type: 'string',
                  description: 'Full UTF-8 target file content. Omit and set delete=true to propose file deletion.',
                },
                delete: {
                  type: 'boolean',
                  description: 'Set true to propose deleting this file instead of providing afterText.',
                },
              },
              required: ['path'],
              additionalProperties: false,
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
          changes: Array<{ path: string; afterText?: string | null; delete?: boolean }>
        }
        const normalizedChanges: Array<{ path: string; afterText: string | null }> = []
        for (const c of args.changes) {
          if (c.delete === true && typeof c.afterText === 'string') {
            return {
              ok: false,
              error: 'CONFLICTING_CHANGE',
              message: `Change for '${c.path}' cannot specify both string 'afterText' and 'delete: true'.`,
            }
          }
          if (c.delete === true || c.afterText === null) {
            normalizedChanges.push({ path: c.path, afterText: null })
          } else if (typeof c.afterText === 'string') {
            normalizedChanges.push({ path: c.path, afterText: c.afterText })
          } else {
            return {
              ok: false,
              error: 'MISSING_CHANGE_CONTENT',
              message: `Change for '${c.path}' must specify either string 'afterText' or 'delete: true'.`,
            }
          }
        }
        const binding = resolveBindingFromExec(ctx, exec.agent)
        const proposals = new ProposalService(getStorage())
        if (args.proposalId && proposals.hasProposal(binding, args.proposalId)) {
          return proposals.reviseProposal({
            ...binding,
            proposalId: args.proposalId,
            rationale: args.rationale,
            evidenceVersion: args.evidenceVersion,
            changes: normalizedChanges,
            requestReviewNow: false,
          })
        }
        return proposals.createProposal({
          ...binding,
          proposalId: args.proposalId,
          title: args.title || 'Specification proposal',
          rationale: args.rationale,
          evidenceVersion: args.evidenceVersion,
          changes: normalizedChanges,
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
          proposalId: { type: 'string', description: 'Proposal ID to submit for human review.' },
          revision: { type: 'integer', description: 'Optional revision number; defaults to latest draft.' },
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
        const db = getStorage()
        return new ProposalService(db).requestReview({
          ...binding,
          proposalId: args.proposalId,
          revision: args.revision,
          reviewSessionId: resolveReviewSessionId(db, exec.agent),
        })
      },
    },
    {
      name: 'sdd_record_case',
      description: 'Record an OBSERVING case from user-commissioned tweak evidence with source deduplication.',
      parameters: {
        type: 'object',
        properties: {
          caseId: { type: 'string', description: 'Unique case identifier.' },
          sourceEvent: { type: 'string', description: 'Originating event type identifier.' },
          changeId: { type: 'string', description: 'Deduplication key for the underlying change.' },
          sourceType: { type: 'string', description: 'Source category (e.g., user_tweak, hotfix).' },
          intent: { type: 'string', description: 'Observed user intent summary.' },
          diffRef: { type: 'string', description: 'Commit, patch, or diff reference.' },
          anchors: {
            type: 'object',
            description: 'Code or spec anchor references.',
            properties: {
              file: { type: 'string' },
              clause: { type: 'string' },
              line: { type: 'integer' },
              note: { type: 'string' },
            },
            additionalProperties: true,
          },
          scope: {
            type: 'object',
            description: 'Applicability scope metadata.',
            properties: {
              targetObject: { type: 'string' },
              operation: { type: 'string' },
              clauseRef: { type: 'string' },
              summary: { type: 'string' },
            },
            additionalProperties: true,
          },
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
          status: { type: 'string', enum: ['OBSERVING', 'EXEMPT', 'GRADUATED'], description: 'Filter by case status.' },
          clauseRef: { type: 'string', description: 'Filter by specification clause reference.' },
          targetObject: { type: 'string', description: 'Target object name for precedent lookup.' },
          operation: { type: 'string', description: 'Operation name for precedent lookup.' },
          at: { type: 'string', description: 'ISO-8601 timestamp for active precedent lookup.' },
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
          mode: { type: 'string', enum: ['hotfix', 'case_ready'], description: 'Audit evaluation mode.' },
          change: {
            type: 'object',
            description: 'Observed change record (required when mode=hotfix).',
            properties: {
              project: { type: 'string' },
              worktree: { type: 'string' },
              baseline: { type: 'string' },
              target: { type: 'string' },
              observedAt: { type: 'string' },
              actor: { type: 'string' },
              subject: { type: 'string' },
              path: { type: 'string' },
              clause: { type: 'string' },
            },
            required: ['project', 'worktree', 'baseline', 'target', 'observedAt', 'path', 'clause'],
            additionalProperties: true,
          },
          authorization: {
            type: 'object',
            description: 'Authorization evidence if any; omit when no authorization exists.',
            properties: {
              id: { type: 'string' },
              sourceType: { type: 'string' },
              fixtureVerified: { type: 'boolean' },
              observedAt: { type: 'string' },
              role: { type: 'string' },
              decision: { type: 'string' },
              scope: { type: 'string' },
              effect: {
                type: 'string',
                enum: ['approve_new_behavior', 'retain_existing_clause', 'temporary_emergency', 'undecided'],
              },
              validFrom: { type: 'string' },
              validUntil: { type: 'string' },
              revoked: { type: 'boolean' },
              additionalEvidence: { type: 'string' },
              recordCheck: { type: 'string' },
            },
            additionalProperties: true,
          },
          targetObject: { type: 'string', description: 'Target object for precedent lookup.' },
          operation: { type: 'string', description: 'Operation for precedent lookup.' },
          commonConstraint: { type: 'string', description: 'Shared constraint candidate when mode=case_ready.' },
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
