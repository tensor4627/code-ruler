import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { computePathId } from '../core/digest.ts'
import { ApplyService } from '../proposals/apply.ts'
import { ProposalService } from '../proposals/service.ts'
import { resolveDefaultDataDir, StateDatabase } from '../storage/db.ts'

const ALLOWED_SUBCOMMANDS = new Set([
  'selftest',
  'crash-after-decision',
  'crash-after-file',
  'recover',
  'status',
])

export class M0DiagnosticsController {
  private readonly dataDir: string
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

  handleRawInput(rawInput: string): { readonly kind: 'success' | 'error'; readonly text: string } {
    const trimmed = rawInput.trim()
    if (!ALLOWED_SUBCOMMANDS.has(trimmed)) {
      return {
        kind: 'error',
        text: 'Invalid /sdd-m0-store subcommand. Allowed: selftest, crash-after-decision, crash-after-file, recover, status.',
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

    // Close and reopen the database to verify durable persistence across handle close.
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

    // Also include disk content check for m0-lab repos if present.
    const labFiles: Record<string, string | null> = {}
    for (const [label, rel] of [
      ['crashDecFirst', 'm0-lab/repo-crash-decision/docs/first.md'],
      ['crashDecSecond', 'm0-lab/repo-crash-decision/docs/second.md'],
      ['crashFileFirst', 'm0-lab/repo-crash-file/docs/first.md'],
      ['crashFileSecond', 'm0-lab/repo-crash-file/docs/second.md'],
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
