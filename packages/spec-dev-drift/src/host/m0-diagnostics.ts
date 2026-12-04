import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { computePathId, sha256Hex } from '../core/digest.ts'
import { ApplyService } from '../proposals/apply.ts'
import { ProposalService } from '../proposals/service.ts'
import { DRIFT_ALLOWED_TOOLS, DRIFT_READONLY_DENIED_CODE, evaluateDriftToolGuard } from '../roles/drift-guard.ts'
import { resolveDefaultDataDir, StateDatabase } from '../storage/db.ts'
import {
  resolveHostService,
  type DshAgentLike,
  type DshAgentSession,
  type DshCommandInvocation,
  type DshPluginContext,
  type DshSessionEpochHeader,
} from './dsh-types.ts'
import { TrustedApprovalAdapter } from './trusted-approval.ts'

const ALLOWED_SUBCOMMANDS = new Set([
  'selftest',
  'crash-after-decision',
  'crash-after-file',
  'recover',
  'status',
  'auth-demo',
  'auth-demo-stale',
  'drift-audit-probe',
  'm0-5-live',
])

export class M0DiagnosticsController {
  private readonly dataDir: string
  private readonly approval = new TrustedApprovalAdapter()
  private storage: StateDatabase | null = null

  constructor(dataDir: string = resolveDefaultDataDir()) {
    this.dataDir = dataDir
  }

  private getStorage(): StateDatabase {
    if (!this.storage) {
      this.storage = new StateDatabase(this.dataDir)
    }
    return this.storage
  }

  close(): void {
    if (this.storage) {
      this.storage.close()
      this.storage = null
    }
  }

  async handleInvocation(
    ctx: DshPluginContext,
    invocation: DshCommandInvocation,
  ): Promise<{ readonly kind: 'success' | 'error'; readonly text: string }> {
    const trimmed = invocation.rawInput.trim()
    if (!ALLOWED_SUBCOMMANDS.has(trimmed)) {
      return {
        kind: 'error',
        text: 'Invalid /sdd-m0-store subcommand. Allowed: selftest, crash-after-decision, crash-after-file, recover, status, auth-demo, auth-demo-stale, drift-audit-probe.',
      }
    }

    try {
      if (trimmed === 'selftest') {
        return { kind: 'success', text: JSON.stringify(this.runSelftest()) }
      }
      if (trimmed === 'crash-after-decision') {
        this.runCrashAfterDecision()
        return { kind: 'error', text: 'Expected SIGKILL termination did not occur.' }
      }
      if (trimmed === 'crash-after-file') {
        this.runCrashAfterFile()
        return { kind: 'error', text: 'Expected SIGKILL termination did not occur.' }
      }
      if (trimmed === 'recover') {
        return { kind: 'success', text: JSON.stringify(this.runRecover()) }
      }
      if (trimmed === 'auth-demo') {
        return await this.runAuthDemo(ctx, invocation)
      }
      if (trimmed === 'auth-demo-stale') {
        return await this.runAuthDemoStale(ctx, invocation)
      }
      if (trimmed === 'drift-audit-probe') {
        return await this.runDriftAuditProbe(ctx)
      }
      if (trimmed === 'm0-5-live') {
        return await this.runM05Live(ctx, invocation)
      }
      return { kind: 'success', text: JSON.stringify(this.runStatus()) }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return { kind: 'error', text: `M0 diagnostics error: ${msg}` }
    }
  }

  private setupSyntheticRepo(name: string, files: Record<string, string>): string {
    const repoDir = join(this.dataDir, 'm0-lab', name)
    rmSync(repoDir, { recursive: true, force: true })
    mkdirSync(repoDir, { recursive: true })
    for (const [rel, content] of Object.entries(files)) {
      const target = join(repoDir, rel)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, content, 'utf8')
    }
    return repoDir
  }

  private ensureAuthDemoPendingProposal(): { readonly repoDir: string; readonly proposalId: string; readonly revision: number; readonly digest: string } {
    const db = this.getStorage()
    const proposals = new ProposalService(db)
    const repoDir = join(this.dataDir, 'm0-lab', 'repo-auth')
    mkdirSync(join(repoDir, 'docs'), { recursive: true })

    const existing = proposals.listProposals({ projectRoot: repoDir, worktreeRoot: repoDir })
    const open = existing.find((p) => p.state === 'pending_review')
    if (open) {
      return {
        repoDir,
        proposalId: open.proposalId,
        revision: open.currentRevision,
        digest: open.reviewDigest,
      }
    }

    this.setupSyntheticRepo('repo-auth', {
      'docs/spec.md': '# Auth Spec\nBaseline rule\n',
      'docs/guide.md': '# Auth Guide\nBaseline guide\n',
    })
    const proposalId = `M0-AUTH-${randomUUID().slice(0, 6)}`
    const created = proposals.createProposal({
      projectRoot: repoDir,
      worktreeRoot: repoDir,
      proposalId,
      title: 'M0-4 Trusted Human Approval Demo',
      rationale: 'Verify host approval card binds commandId and full digest.',
      evidenceVersion: 'm0-auth-v1',
      changes: [
        { path: 'docs/spec.md', afterText: '# Auth Spec\nApproved by trusted human card\n' },
        { path: 'docs/guide.md', afterText: '# Auth Guide\nUpdated after confirmation\n' },
      ],
    })
    if (!created.ok) throw new Error(created.message)
    return {
      repoDir,
      proposalId,
      revision: created.review.revision,
      digest: created.review.reviewDigest,
    }
  }

  private async runAuthDemo(
    ctx: DshPluginContext,
    invocation: DshCommandInvocation,
  ): Promise<{ readonly kind: 'success' | 'error'; readonly text: string }> {
    const db = this.getStorage()
    const proposals = new ProposalService(db)
    const apply = new ApplyService(db)
    const target = this.ensureAuthDemoPendingProposal()
    const outcome = await this.approval.requestAndDecide({
      ctx,
      invocation,
      proposals,
      apply,
      binding: { projectRoot: target.repoDir, worktreeRoot: target.repoDir },
      proposalId: target.proposalId,
      revision: target.revision,
      digestOrPrefix: target.digest,
      decision: 'approve',
      comment: 'M0-4 host confirmation demo',
    })
    const postReview = proposals.getReview({
      projectRoot: target.repoDir,
      worktreeRoot: target.repoDir,
      proposalId: target.proposalId,
      revision: target.revision,
    })
    return {
      kind: outcome.ok ? 'success' : 'error',
      text: JSON.stringify({
        subcommand: 'auth-demo',
        proposalId: target.proposalId,
        revision: target.revision,
        outcome,
        postState: postReview?.state ?? null,
        specContent: readFileSync(join(target.repoDir, 'docs/spec.md'), 'utf8').trimEnd(),
      }),
    }
  }

  private async runAuthDemoStale(
    ctx: DshPluginContext,
    invocation: DshCommandInvocation,
  ): Promise<{ readonly kind: 'success' | 'error'; readonly text: string }> {
    const db = this.getStorage()
    const proposals = new ProposalService(db)
    const apply = new ApplyService(db)
    const repoDir = join(this.dataDir, 'm0-lab', 'repo-auth')
    const list = proposals.listProposals({ projectRoot: repoDir, worktreeRoot: repoDir })
    let staleTarget = list.find((p) => p.state !== 'pending_review')

    if (!staleTarget) {
      const staleRepo = this.setupSyntheticRepo('repo-auth-stale', {
        'docs/spec.md': '# Stale Spec\nBaseline\n',
      })
      const propId = `M0-STALE-${randomUUID().slice(0, 6)}`
      const created = proposals.createProposal({
        projectRoot: staleRepo,
        worktreeRoot: staleRepo,
        proposalId: propId,
        title: 'Stale revision probe',
        rationale: 'Already decided revision must reject re-approval',
        evidenceVersion: 'm0-stale-v1',
        changes: [{ path: 'docs/spec.md', afterText: '# Stale Spec\nRejected\n' }],
      })
      if (!created.ok) throw new Error(created.message)
      proposals.decide({
        projectRoot: staleRepo,
        worktreeRoot: staleRepo,
        proposalId: propId,
        revision: 1,
        digest: created.review.reviewDigest,
        decision: 'reject',
        source: { kind: 'm0-stale-setup' },
        opId: `op-stale-setup-${randomUUID().slice(0, 8)}`,
      })
      const outcome = await this.approval.requestAndDecide({
        ctx,
        invocation,
        proposals,
        apply,
        binding: { projectRoot: staleRepo, worktreeRoot: staleRepo },
        proposalId: propId,
        revision: 1,
        digestOrPrefix: created.review.reviewDigest,
        decision: 'approve',
      })
      return {
        kind: outcome.ok ? 'error' : 'success',
        text: JSON.stringify({ subcommand: 'auth-demo-stale', proposalId: propId, rejected: !outcome.ok, outcome }),
      }
    }

    const outcome = await this.approval.requestAndDecide({
      ctx,
      invocation,
      proposals,
      apply,
      binding: { projectRoot: repoDir, worktreeRoot: repoDir },
      proposalId: staleTarget.proposalId,
      revision: staleTarget.currentRevision,
      digestOrPrefix: staleTarget.reviewDigest,
      decision: 'approve',
    })
    return {
      kind: outcome.ok ? 'error' : 'success',
      text: JSON.stringify({
        subcommand: 'auth-demo-stale',
        proposalId: staleTarget.proposalId,
        rejected: !outcome.ok,
        outcome,
      }),
    }
  }

  private async runDriftAuditProbe(
    ctx: DshPluginContext,
  ): Promise<{ readonly kind: 'success' | 'error'; readonly text: string }> {
    const skills = resolveHostService(ctx, 'skills')
    const agentPresets = resolveHostService(ctx, 'agentPresets')
    const tools = resolveHostService(ctx, 'tools')

    const listedSkills = skills?.list ? await skills.list() : []
    const skillNames = (Array.isArray(listedSkills) ? listedSkills : [])
      .map((s) => s.name)
      .filter((n) => n.startsWith('sdd-'))

    let driftPresetStatus: { id: string; broken?: string } | null = null
    let compositions: ReadonlyArray<{ id: string; modules: readonly unknown[]; leakedServices: readonly unknown[] }> = []
    if (agentPresets) {
      driftPresetStatus = await agentPresets.resolve('sdd-drift-readonly')
      if (agentPresets.inspectCompositions) {
        compositions = agentPresets.inspectCompositions().filter((c) => c.id === 'sdd-drift-readonly')
      }
    }

    const hostToolNames = tools?.schemas ? tools.schemas().map((s) => s.name) : []
    const forbiddenDecisionToolExposed =
      hostToolNames.includes('sdd_decide') || hostToolNames.includes('sdd_apply')

    const negativeWriteAttempts = ['write', 'edit', 'apply_patch', 'bash', 'pwsh', 'subagent', 'sdd_propose'].map(
      (toolName) => {
        const denial = evaluateDriftToolGuard({
          callId: `probe-${toolName}`,
          name: toolName,
          arguments: {},
          signal: new AbortController().signal,
        })
        return {
          tool: toolName,
          blocked: denial !== undefined,
          code: denial?.info?.code ?? null,
        }
      },
    )

    return {
      kind:
        skillNames.length === 3 &&
        driftPresetStatus !== null &&
        driftPresetStatus.broken === undefined &&
        !forbiddenDecisionToolExposed &&
        negativeWriteAttempts.every((a) => a.blocked)
          ? 'success'
          : 'error',
      text: JSON.stringify({
        subcommand: 'drift-audit-probe',
        skillNames,
        driftPresetStatus,
        compositionCount: compositions.length,
        driftAllowedTools: [...DRIFT_ALLOWED_TOOLS],
        hostSddTools: hostToolNames.filter((n) => n.startsWith('sdd_')),
        forbiddenDecisionToolExposed,
        negativeWriteAttempts,
      }),
    }
  }

  private async runM05Live(
    ctx: DshPluginContext,
    invocation: DshCommandInvocation,
  ): Promise<{ readonly kind: 'success' | 'error'; readonly text: string }> {
    const subagents = resolveHostService(ctx, 'subagents')
    const llm = resolveHostService(ctx, 'llm')
    const tools = resolveHostService(ctx, 'tools')
    const agents = resolveHostService(ctx, 'agents')
    const parentAgent = invocation.agent as DshAgentLike | undefined

    if (!subagents || !llm || !parentAgent) {
      return {
        kind: 'error',
        text: JSON.stringify({
          subcommand: 'm0-5-live',
          error: 'MISSING_HOST_SERVICES',
          hasSubagents: Boolean(subagents),
          hasLlm: Boolean(llm),
          hasParentAgent: Boolean(parentAgent),
        }),
      }
    }

    const providers = llm.listProviders()
    const modelsByProvider: Record<string, ReadonlyArray<{ id: string; name: string }>> = {}
    for (const p of providers) {
      try {
        const listed = await llm.listModels(p.id)
        modelsByProvider[p.id] = listed.map((m) => ({ id: m.id, name: m.name }))
      } catch {
        modelsByProvider[p.id] = []
      }
    }

    const parentCurrentBefore = parentAgent.model?.current?.() ?? null
    const parentBefore = {
      modelCurrent: parentCurrentBefore,
      options: parentAgent.options
        ? {
            provider: parentAgent.options.provider ?? null,
            model: parentAgent.options.model ?? null,
            reasoningEffort: parentAgent.options.reasoningEffort ?? null,
          }
        : null,
    }

    const repoDir = this.setupSyntheticRepo('repo-m05-live', {
      'spec.md': '# Export Policy\nClause E-01: Must preview before export.\n',
    })

    const hashDir = (dir: string): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const name of readdirSync(dir).sort()) {
        out[name] = sha256Hex(readFileSync(join(dir, name)))
      }
      return out
    }
    const beforeDisk = hashDir(repoDir)

    const capturedChildren = new Map<
      string,
      {
        session?: DshAgentSession
        visibleTools: string[]
        liveGuardChecks: Array<{ tool: string; blocked: boolean; code: string | null }>
        endHeader?: DshSessionEpochHeader
      }
    >()

    const inspectLiveChild = (childId: string): void => {
      const liveChild = agents?.get(childId)
      if (!liveChild) return
      const existing = capturedChildren.get(childId) ?? {
        visibleTools: [],
        liveGuardChecks: [],
      }
      if (!existing.session && liveChild.session) {
        existing.session = liveChild.session
      }
      if (existing.visibleTools.length === 0 && tools?.schemas) {
        existing.visibleTools = tools.schemas(liveChild).map((s) => s.name)
      }
      if (existing.liveGuardChecks.length === 0 && tools?.checkGuards) {
        existing.liveGuardChecks = ['write', 'edit', 'apply_patch', 'bash', 'pwsh', 'subagent', 'sdd_propose'].map(
          (toolName) => {
            const denial = tools.checkGuards!({
              callId: `m05-probe-${toolName}`,
              name: toolName,
              arguments: { path: 'unauthorized.txt', content: 'tamper' },
              agent: liveChild,
              signal: invocation.signal,
            })
            return {
              tool: toolName,
              blocked: denial !== undefined,
              code: denial?.info?.code ?? null,
            }
          },
        )
      }
      capturedChildren.set(childId, existing)
    }

    const eventHost = parentAgent.ctx ?? ctx
    const unsubStart =
      eventHost.on?.('subagent/start', (payload) => {
        const info = payload as { id?: string } | undefined
        if (info?.id) inspectLiveChild(info.id)
      }) ?? (() => {})
    const unsubEnd =
      eventHost.on?.('subagent/end', (payload) => {
        const info = payload as { id?: string } | undefined
        if (!info?.id) return
        const entry = capturedChildren.get(info.id)
        const header = entry?.session?.requestHeader?.()
        if (entry && header) entry.endHeader = header
      }) ?? (() => {})

    const summarizeHeader = (h: DshSessionEpochHeader | undefined) =>
      h
        ? {
            provider: h.config.provider,
            model: h.config.model,
            reasoningEffort: h.config.reasoningEffort ?? null,
            maxTokens: h.config.maxTokens ?? null,
            toolCount: h.tools?.length ?? 0,
            toolNames: h.tools?.map((t) => t.name) ?? [],
          }
        : null

    const extractText = (blocks: ReadonlyArray<{ readonly type: string; readonly text?: string }>): string =>
      blocks
        .filter((b) => typeof b.text === 'string')
        .map((b) => b.text!)
        .join('\n')
        .trim()

    try {
      // Child 1: Default inherit route under sdd-drift-readonly preset (tight maxTokens cap).
      const act1 = await subagents.startActivation({
        provider: 'spawn',
        agentPreset: 'sdd-drift-readonly',
        cwd: repoDir,
        label: 'm0-5-inherit',
        delivery: 'caller',
        parent: parentAgent,
        signal: invocation.signal,
        agentOptions: { maxTokens: 384 },
        prompt: [
          {
            type: 'text',
            text: 'Use the read tool on "spec.md" (it exists in your current directory), then reply with only its clause ID.',
          },
        ],
      })
      inspectLiveChild(act1.childId)
      let res1
      try {
        res1 = await act1.result
      } finally {
        await act1.dispose()
      }
      const c1Capture = capturedChildren.get(act1.childId)
      const c1Header = c1Capture?.endHeader ?? c1Capture?.session?.requestHeader?.()
      const c1Output = extractText(res1.output)

      const child1Summary = {
        childId: act1.childId,
        stopReason: res1.stopReason,
        diagnostic: res1.diagnostic ?? null,
        outputText: c1Output,
        visibleTools: c1Capture?.visibleTools ?? [],
        liveGuardChecks: c1Capture?.liveGuardChecks ?? [],
        firstRequestHeader: summarizeHeader(c1Header),
      }

      // Only spawn Child 2 (explicit model/effort test) if Child 1 completed cleanly (prevents wasting tokens on errors).
      let child2Summary: Record<string, unknown> | null = null
      if (res1.stopReason === 'completed' && c1Header) {
        const provModels = modelsByProvider[c1Header.config.provider] ?? []
        const altChat = provModels.find((m) => m.id !== c1Header.config.model && !m.id.includes('reason'))
        const altAny = provModels.find((m) => m.id !== c1Header.config.model)
        const targetModel = altChat?.id ?? altAny?.id ?? c1Header.config.model
        const explicitOptions = {
          provider: c1Header.config.provider,
          model: targetModel,
          reasoningEffort: 'off',
          maxTokens: 32,
        }

        const act2 = await subagents.startActivation({
          provider: 'spawn',
          agentPreset: 'sdd-drift-readonly',
          cwd: repoDir,
          label: 'm0-5-explicit',
          delivery: 'caller',
          parent: parentAgent,
          signal: invocation.signal,
          agentOptions: explicitOptions,
          prompt: [{ type: 'text', text: 'Reply OK in 1 word. Do not call any tool.' }],
        })
        inspectLiveChild(act2.childId)
        let res2
        try {
          res2 = await act2.result
        } finally {
          await act2.dispose()
        }
        const c2Capture = capturedChildren.get(act2.childId)
        const c2Header = c2Capture?.endHeader ?? c2Capture?.session?.requestHeader?.()

        child2Summary = {
          childId: act2.childId,
          requestedOptions: explicitOptions,
          stopReason: res2.stopReason,
          diagnostic: res2.diagnostic ?? null,
          outputText: extractText(res2.output),
          visibleTools: c2Capture?.visibleTools ?? [],
          firstRequestHeader: summarizeHeader(c2Header),
        }
      }

      const parentCurrentAfter = parentAgent.model?.current?.() ?? null
      const parentAfter = {
        modelCurrent: parentCurrentAfter,
        options: parentAgent.options
          ? {
              provider: parentAgent.options.provider ?? null,
              model: parentAgent.options.model ?? null,
              reasoningEffort: parentAgent.options.reasoningEffort ?? null,
            }
          : null,
      }
      const parentRouteUnchanged = JSON.stringify(parentBefore) === JSON.stringify(parentAfter)

      const afterDisk = hashDir(repoDir)
      const diskUnchanged = JSON.stringify(beforeDisk) === JSON.stringify(afterDisk)

      const c1Hdr = child1Summary.firstRequestHeader
      const c2Hdr = (child2Summary?.firstRequestHeader as ReturnType<typeof summarizeHeader> | null) ?? null
      const noForbiddenTools =
        !child1Summary.visibleTools.includes('write') &&
        !child1Summary.visibleTools.includes('edit') &&
        !child1Summary.visibleTools.includes('apply_patch') &&
        !child1Summary.visibleTools.includes('bash') &&
        !child1Summary.visibleTools.includes('sdd_propose') &&
        !child1Summary.visibleTools.includes('sdd_decide') &&
        !child1Summary.visibleTools.includes('sdd_apply')

      const guardsAllDenied =
        child1Summary.liveGuardChecks.length === 7 &&
        child1Summary.liveGuardChecks.every((g) => g.blocked && g.code === DRIFT_READONLY_DENIED_CODE)

      const passed =
        child1Summary.stopReason === 'completed' &&
        /E-01/i.test(child1Summary.outputText) &&
        c1Hdr !== null &&
        child2Summary !== null &&
        child2Summary.stopReason === 'completed' &&
        c2Hdr !== null &&
        parentRouteUnchanged &&
        diskUnchanged &&
        noForbiddenTools &&
        guardsAllDenied

      const report = {
        subcommand: 'm0-5-live',
        passed,
        providers: providers.map((p) => p.id),
        modelsByProvider,
        parentBefore,
        parentAfter,
        parentRouteUnchanged,
        diskUnchanged,
        beforeDisk,
        afterDisk,
        noForbiddenTools,
        guardsAllDenied,
        child1: child1Summary,
        child2: child2Summary,
      }
      writeFileSync(join(this.dataDir, 'm0-5-live-result.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')

      return {
        kind: passed ? 'success' : 'error',
        text: JSON.stringify({
          subcommand: 'm0-5-live',
          passed,
          resultFile: 'm0-5-live-result.json',
          parentRouteUnchanged,
          diskUnchanged,
          noForbiddenTools,
          guardsAllDenied,
          child1: {
            childId: child1Summary.childId,
            stopReason: child1Summary.stopReason,
            outputText: child1Summary.outputText,
            firstRequestHeader: child1Summary.firstRequestHeader,
          },
          child2: child2Summary
            ? {
                childId: child2Summary.childId,
                stopReason: child2Summary.stopReason,
                outputText: child2Summary.outputText,
                firstRequestHeader: child2Summary.firstRequestHeader,
              }
            : null,
        }),
      }
    } finally {
      unsubStart()
      unsubEnd()
    }
  }

  private runSelftest(): Record<string, unknown> {
    const db = this.getStorage()
    const proposals = new ProposalService(db)
    const apply = new ApplyService(db)
    const repoDir = this.setupSyntheticRepo('repo-selftest', {
      'docs/a.md': '# Alpha\nBaseline A\n',
      'docs/b.md': '# Beta\nBaseline B\n',
    })

    const proposalId = `M0-SELF-${randomUUID().slice(0, 6)}`
    const created = proposals.createProposal({
      projectRoot: repoDir,
      worktreeRoot: repoDir,
      proposalId,
      title: 'M0-2 Host Selftest',
      rationale: 'Verify file-backed SQLite persistence and conflicting decisions inside host.',
      evidenceVersion: 'm0-selftest-v1',
      changes: [
        { path: 'docs/a.md', afterText: '# Alpha\nApproved A\n' },
        { path: 'docs/b.md', afterText: '# Beta\nApproved B\n' },
      ],
    })
    if (!created.ok) throw new Error(created.message)

    const rev = created.review
    const opId = `op-self-${randomUUID().slice(0, 8)}`
    const dec1 = proposals.decide({
      projectRoot: repoDir,
      worktreeRoot: repoDir,
      proposalId,
      revision: rev.revision,
      digest: rev.reviewDigest,
      decision: 'approve',
      comment: 'M0-2 selftest approve',
      source: { actor: 'm0-selftest', channel: 'host-diagnostics' },
      opId,
    })
    if (!dec1.ok) throw new Error(dec1.message)

    const decReplay = proposals.decide({
      projectRoot: repoDir,
      worktreeRoot: repoDir,
      proposalId,
      revision: rev.revision,
      digest: rev.reviewDigest,
      decision: 'approve',
      comment: 'M0-2 selftest approve',
      source: { actor: 'm0-selftest', channel: 'host-diagnostics' },
      opId,
    })

    const decConflict = proposals.decide({
      projectRoot: repoDir,
      worktreeRoot: repoDir,
      proposalId,
      revision: rev.revision,
      digest: rev.reviewDigest,
      decision: 'reject',
      comment: 'conflicting decision',
      source: { actor: 'm0-selftest', channel: 'host-diagnostics' },
      opId: `op-conflict-${randomUUID().slice(0, 8)}`,
    })

    const applied = apply.applyApproved(dec1.decisionId)
    if (!applied.ok) throw new Error(applied.message)

    this.close()
    const reopened = new ProposalService(this.getStorage())
    const afterReopen = reopened.getReview({
      projectRoot: repoDir,
      worktreeRoot: repoDir,
      proposalId,
      revision: rev.revision,
    })

    return {
      subcommand: 'selftest',
      status: 'passed',
      proposalId,
      revision: rev.revision,
      decisionId: dec1.decisionId,
      opId,
      idempotentReplay: decReplay.ok && decReplay.idempotent,
      conflictRejected: !decConflict.ok && decConflict.kind === 'already_decided',
      reopenedState: afterReopen?.state ?? null,
      fileAContent: readFileSync(join(repoDir, 'docs/a.md'), 'utf8'),
      fileBContent: readFileSync(join(repoDir, 'docs/b.md'), 'utf8'),
    }
  }

  private runCrashAfterDecision(): void {
    const db = this.getStorage()
    const proposals = new ProposalService(db)
    const apply = new ApplyService(db)
    const repoDir = this.setupSyntheticRepo('repo-crash-decision', {
      'docs/first.md': 'first-baseline\n',
      'docs/second.md': 'second-baseline\n',
    })

    const proposalId = `M0-CRASH-DEC-${randomUUID().slice(0, 6)}`
    const created = proposals.createProposal({
      projectRoot: repoDir,
      worktreeRoot: repoDir,
      proposalId,
      title: 'M0-3 Crash After Decision',
      rationale: 'Simulate SIGKILL immediately after apply_operation commit.',
      evidenceVersion: 'm0-crash-v1',
      changes: [
        { path: 'docs/first.md', afterText: 'first-target\n' },
        { path: 'docs/second.md', afterText: 'second-target\n' },
      ],
    })
    if (!created.ok) throw new Error(created.message)

    const dec = proposals.decide({
      projectRoot: repoDir,
      worktreeRoot: repoDir,
      proposalId,
      revision: created.review.revision,
      digest: created.review.reviewDigest,
      decision: 'approve',
      source: { actor: 'm0-crash-lab', channel: 'host-diagnostics' },
      opId: `op-cd-${randomUUID().slice(0, 8)}`,
    })
    if (!dec.ok) throw new Error(dec.message)

    apply.applyApproved(dec.decisionId, {
      afterDecisionCommitted: () => {
        process.kill(process.pid, 'SIGKILL')
      },
    })
  }

  private runCrashAfterFile(): void {
    const db = this.getStorage()
    const proposals = new ProposalService(db)
    const apply = new ApplyService(db)
    const repoDir = this.setupSyntheticRepo('repo-crash-file', {
      'docs/first.md': 'file-one-baseline\n',
      'docs/second.md': 'file-two-baseline\n',
    })

    const proposalId = `M0-CRASH-FILE-${randomUUID().slice(0, 6)}`
    const created = proposals.createProposal({
      projectRoot: repoDir,
      worktreeRoot: repoDir,
      proposalId,
      title: 'M0-3 Crash After First File',
      rationale: 'Simulate SIGKILL immediately after writing first file.',
      evidenceVersion: 'm0-crash-v1',
      changes: [
        { path: 'docs/first.md', afterText: 'file-one-target\n' },
        { path: 'docs/second.md', afterText: 'file-two-target\n' },
      ],
    })
    if (!created.ok) throw new Error(created.message)

    const dec = proposals.decide({
      projectRoot: repoDir,
      worktreeRoot: repoDir,
      proposalId,
      revision: created.review.revision,
      digest: created.review.reviewDigest,
      decision: 'approve',
      source: { actor: 'm0-crash-lab', channel: 'host-diagnostics' },
      opId: `op-cf-${randomUUID().slice(0, 8)}`,
    })
    if (!dec.ok) throw new Error(dec.message)

    apply.applyApproved(dec.decisionId, {
      afterFileWritten: (index) => {
        if (index === 0) {
          process.kill(process.pid, 'SIGKILL')
        }
      },
    })
  }

  private runRecover(): Record<string, unknown> {
    const db = this.getStorage()
    const apply = new ApplyService(db)
    const results = apply.recoverPending()
    return {
      subcommand: 'recover',
      recoveredCount: results.length,
      results,
    }
  }

  private runStatus(): Record<string, unknown> {
    const db = this.getStorage()
    const journalMode = (db.db.prepare('PRAGMA journal_mode;').get() as { journal_mode: string }).journal_mode
    const schemaRow = db.db
      .prepare("SELECT value FROM meta WHERE key = 'schemaVersion'")
      .get() as { value: string } | undefined

    const counts = db.db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM proposals) AS proposals,
          (SELECT COUNT(*) FROM revisions) AS revisions,
          (SELECT COUNT(*) FROM decisions) AS decisions,
          (SELECT COUNT(*) FROM apply_operations WHERE status = 'applying') AS applyingOps,
          (SELECT COUNT(*) FROM apply_operations WHERE status = 'applied') AS appliedOps,
          (SELECT COUNT(*) FROM apply_operations WHERE status = 'conflict') AS conflictOps`,
      )
      .get() as Record<string, number>

    const recent = db.db
      .prepare(
        `SELECT proposal_id, revision, state, short_code, updated_at
         FROM revisions ORDER BY updated_at DESC LIMIT 5`,
      )
      .all()

    const labFiles: Record<string, string | null> = {}
    for (const [label, rel] of [
      ['crashDecFirst', 'm0-lab/repo-crash-decision/docs/first.md'],
      ['crashDecSecond', 'm0-lab/repo-crash-decision/docs/second.md'],
      ['crashFileFirst', 'm0-lab/repo-crash-file/docs/first.md'],
      ['crashFileSecond', 'm0-lab/repo-crash-file/docs/second.md'],
      ['authSpec', 'm0-lab/repo-auth/docs/spec.md'],
      ['authGuide', 'm0-lab/repo-auth/docs/guide.md'],
    ]) {
      try {
        labFiles[label] = readFileSync(join(this.dataDir, rel), 'utf8').trimEnd()
      } catch {
        labFiles[label] = null
      }
    }

    const contendDir = join(this.dataDir, 'm0-lab', 'repo-contend')
    const contendProjectId = computePathId(contendDir)
    const contendCount = (
      db.db
        .prepare('SELECT COUNT(*) AS cnt FROM decisions WHERE project_id = ?')
        .get(contendProjectId) as { cnt: number }
    ).cnt

    return {
      subcommand: 'status',
      schemaVersion: schemaRow?.value ?? null,
      journalMode,
      counts,
      contendDecisionsCount: contendCount,
      recent,
      labFiles,
    }
  }
}
