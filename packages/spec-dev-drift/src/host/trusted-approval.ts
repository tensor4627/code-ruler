import { ApplyService, type ApplyResult } from '../proposals/apply.ts'
import {
  ProposalService,
  type DecideResult,
  type DecisionChoice,
  type ProjectBinding,
} from '../proposals/service.ts'
import type {
  DshAgentLike,
  DshAgentsRegistry,
  DshCommandInvocation,
  DshPluginContext,
  DshUserQuestionsService,
} from './dsh-types.ts'

export interface TrustedApprovalRequest {
  readonly ctx: DshPluginContext
  readonly invocation: DshCommandInvocation
  readonly proposals: ProposalService
  readonly apply: ApplyService
  readonly binding: ProjectBinding
  readonly proposalId: string
  readonly revision: number
  readonly digestOrPrefix: string
  readonly decision: DecisionChoice
  readonly comment?: string
}

export type TrustedApprovalOutcome =
  | {
      readonly ok: true
      readonly decisionResult: Extract<DecideResult, { readonly ok: true }>
      readonly applyResult: ApplyResult | null
      readonly source: Record<string, unknown>
    }
  | {
      readonly ok: false
      readonly kind:
        | 'untrusted_caller'
        | 'no_user_questions_provider'
        | 'ambiguous_digest'
        | 'not_found'
        | 'stale'
        | 'already_decided'
        | 'digest_mismatch'
        | 'cancelled_by_user'
        | 'approval_unavailable'
        | 'decide_failed'
      readonly code?: string
      readonly message: string
    }

function resolveService<T>(ctx: DshPluginContext, key: keyof DshPluginContext & string): T | undefined {
  const fromGet = ctx.get?.<T>(key)
  if (fromGet !== undefined) return fromGet
  return ctx[key] as T | undefined
}

function validateLiveRootCaller(ctx: DshPluginContext, invocation: DshCommandInvocation):
  | { readonly ok: true; readonly agent: DshAgentLike }
  | { readonly ok: false; readonly code: string; readonly message: string } {
  const agent = invocation.agent as DshAgentLike | undefined
  if (!agent || typeof agent !== 'object' || typeof agent.id !== 'string' || !agent.id) {
    return { ok: false, code: 'AGENT_MISSING', message: 'Human confirmation requires a live root session agent.' }
  }
  if (agent.session?.header?.origin === 'subagent') {
    return {
      ok: false,
      code: 'DELEGATED_CALLER',
      message: 'Subagent sessions are forbidden from authorizing specification decisions.',
    }
  }
  const agents = resolveService<DshAgentsRegistry>(ctx, 'agents')
  if (agents && agents.get(agent.id) !== agent) {
    return {
      ok: false,
      code: 'CALLER_NOT_LIVE',
      message: 'Caller agent does not match the live root agent instance in registry.',
    }
  }
  return { ok: true, agent }
}

function decisionLabels(decision: DecisionChoice): { readonly confirm: string; readonly cancel: string; readonly title: string } {
  if (decision === 'approve') {
    return { confirm: '确认批准并采纳', cancel: '取消', title: '批准规范提案' }
  }
  if (decision === 'return') {
    return { confirm: '确认退回修改', cancel: '取消', title: '退回规范提案' }
  }
  return { confirm: '确认拒绝提案', cancel: '取消', title: '拒绝规范提案' }
}

export class TrustedApprovalAdapter {
  async requestAndDecide(req: TrustedApprovalRequest): Promise<TrustedApprovalOutcome> {
    // 1. Authenticate caller is a live root agent (never a subagent or detached fake).
    const callerCheck = validateLiveRootCaller(req.ctx, req.invocation)
    if (!callerCheck.ok) {
      return { ok: false, kind: 'untrusted_caller', code: callerCheck.code, message: callerCheck.message }
    }

    // 2. Fail closed if host userQuestions service is absent.
    const userQuestions = resolveService<DshUserQuestionsService>(req.ctx, 'userQuestions')
    if (!userQuestions) {
      return {
        ok: false,
        kind: 'no_user_questions_provider',
        code: 'NO_PROVIDER',
        message: 'Host userQuestions service is unavailable; proposal remains pending_review.',
      }
    }

    // 3. Resolve full digest / short code and verify revision is still pending_review before prompting.
    const trimmedRef = req.digestOrPrefix.trim().toLowerCase()
    let expectedDigest: string
    if (/^[0-9a-f]{64}$/.test(trimmedRef)) {
      expectedDigest = trimmedRef
    } else {
      const resolved = req.proposals.resolveShortCode({
        ...req.binding,
        prefix: trimmedRef,
      })
      if (!resolved.ok) {
        return {
          ok: false,
          kind: resolved.kind === 'ambiguous' ? 'ambiguous_digest' : 'not_found',
          message: resolved.message,
        }
      }
      if (resolved.proposalId !== req.proposalId || resolved.revision !== req.revision) {
        return {
          ok: false,
          kind: 'digest_mismatch',
          message: `Short code '${trimmedRef}' resolves to ${resolved.proposalId}@${resolved.revision}, not ${req.proposalId}@${req.revision}.`,
        }
      }
      expectedDigest = resolved.reviewDigest
    }

    const review = req.proposals.getReview({
      ...req.binding,
      proposalId: req.proposalId,
      revision: req.revision,
    })
    if (!review) {
      return {
        ok: false,
        kind: 'not_found',
        message: `Revision ${req.proposalId}@${req.revision} not found in bound project/worktree.`,
      }
    }
    if (review.state !== 'pending_review') {
      return {
        ok: false,
        kind: review.decision ? 'already_decided' : 'stale',
        message: `Revision ${req.proposalId}@${req.revision} is in state '${review.state}' and cannot be decided.`,
      }
    }
    if (expectedDigest !== review.reviewDigest) {
      return {
        ok: false,
        kind: 'digest_mismatch',
        message: 'Digest mismatch against stored revision reviewDigest.',
      }
    }

    // 4. Present blocking host-owned approval card via ctx.userQuestions.ask (authenticated owner Peer).
    const labels = decisionLabels(req.decision)
    const fileLines = review.files.map((f) => `- [${f.op}] ${f.path}`).join('\n')
    const detail = [
      `提案: ${review.proposalId}@${review.revision} (${review.title})`,
      `短码: ${review.shortCode}`,
      `完整摘要: ${review.reviewDigest}`,
      `工作树: ${req.binding.worktreeRoot}`,
      `修改理由: ${review.rationale}`,
      `变更文件 (${review.files.length}):`,
      fileLines,
    ].join('\n')

    let answer
    try {
      answer = await userQuestions.ask({
        agent: callerCheck.agent,
        signal: req.invocation.signal,
        questions: [
          {
            id: `sdd-decision-${review.proposalId}-${review.revision}`,
            header: labels.title,
            question: `请确认是否${labels.title} ${review.proposalId}@${review.revision}（短码 ${review.shortCode}）？`,
            detail,
            multiSelect: false,
            options: [
              { label: labels.confirm, description: `绑定摘要 ${review.shortCode} 并提交不可变决定` },
              { label: labels.cancel, description: '保持提案待审状态，不做任何写入' },
            ],
            intent: {
              kind: 'approval',
              approve: labels.confirm,
              reject: labels.cancel,
              subject: { name: 'spec-dev-drift' },
            },
          },
        ],
      })
    } catch (err: unknown) {
      const code = (err as { code?: string } | null)?.code
      const msg = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        kind: code === 'DELEGATED_CALLER' || code === 'CALLER_NOT_LIVE' ? 'untrusted_caller' : 'approval_unavailable',
        code,
        message: `Approval confirmation did not complete (${code ?? 'ERROR'}): ${msg}`,
      }
    }

    const selected = answer.answers?.[0]?.selected ?? []
    if (!selected.includes(labels.confirm)) {
      return {
        ok: false,
        kind: 'cancelled_by_user',
        message: 'User cancelled or declined confirmation; proposal remains pending_review.',
      }
    }

    // 5. Record atomic decision bound to commandId + verified human confirmation source.
    const source: Record<string, unknown> = {
      kind: 'dsh-user-questions-approval',
      commandId: req.invocation.commandId,
      sessionId: callerCheck.agent.id,
      confirmedLabel: labels.confirm,
    }
    const dec = req.proposals.decide({
      ...req.binding,
      proposalId: review.proposalId,
      revision: review.revision,
      digest: review.reviewDigest,
      decision: req.decision,
      comment: req.comment ?? '',
      source,
      opId: `cmd:${req.invocation.commandId}`,
    })

    if (!dec.ok) {
      return {
        ok: false,
        kind: 'decide_failed',
        code: dec.kind,
        message: dec.message,
      }
    }

    let applyResult: ApplyResult | null = null
    if (req.decision === 'approve') {
      applyResult = req.apply.applyApproved(dec.decisionId)
    }

    return {
      ok: true,
      decisionResult: dec,
      applyResult,
      source,
    }
  }
}
