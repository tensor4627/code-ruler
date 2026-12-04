import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { computePathId } from '../core/digest.ts'
import { ApplyService } from '../proposals/apply.ts'
import { ProposalService } from '../proposals/service.ts'
import { DRIFT_ALLOWED_TOOLS, evaluateDriftToolGuard } from '../roles/drift-guard.ts'
import { resolveDefaultDataDir, StateDatabase } from '../storage/db.ts'
import type {
  DshAgentPresetsRegistry,
  DshCommandInvocation,
  DshPluginContext,
  DshSkillRegistry,
  DshToolsService,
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
    const skills = ctx.get?.<DshSkillRegistry>('skills') ?? ctx.skills
    const agentPresets = ctx.get?.<DshAgentPresetsRegistry>('agentPresets') ?? ctx.agentPresets
    const tools = ctx.get?.<DshToolsService>('tools') ?? ctx.tools

    const skillNames = skills?.list
      ? (await skills.list()).skills.map((s) => s.name).filter((n) => n.startsWith('sdd-'))
      : []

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
