import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { DshAgentLike, DshCommandInvocation, DshPluginContext } from '../src/host/dsh-types.ts'
import { TrustedApprovalAdapter } from '../src/host/trusted-approval.ts'
import { ApplyService } from '../src/proposals/apply.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'

test('TrustedApprovalAdapter enforces root caller, fail-closed NO_PROVIDER/ASK_CANCELLED, cancel safety, and bound commandId+digest approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-auth-'))
  const wt = join(root, 'repo')
  const dataDir = join(root, 'data')
  mkdirSync(wt, { recursive: true })
  writeFileSync(join(wt, 'spec.md'), 'Baseline spec\n', 'utf8')

  const db = new StateDatabase(dataDir)
  const proposals = new ProposalService(db)
  const apply = new ApplyService(db)
  const adapter = new TrustedApprovalAdapter()

  try {
    const created = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-AUTH-1',
      title: 'Auth test',
      rationale: 'Verify trusted approval',
      evidenceVersion: 'ev-auth',
      changes: [{ path: 'spec.md', afterText: 'Approved spec\n' }],
    })
    assert.equal(created.ok, true)
    const rev = created.review

    const rootAgent: DshAgentLike = {
      id: 'sess-root',
      session: { id: 'sess-root', header: { id: 'sess-root', cwd: wt } },
    }
    const subAgent: DshAgentLike = {
      id: 'sess-sub',
      session: { id: 'sess-sub', header: { id: 'sess-sub', cwd: wt, origin: 'subagent', parentSession: 'sess-root' } },
    }

    const makeInv = (commandId: string, agent: unknown): DshCommandInvocation => ({
      commandId,
      agent,
      rawInput: '',
      attachments: [],
      signal: new AbortController().signal,
    })

    // 1. Subagent origin is rejected immediately
    const subRes = await adapter.requestAndDecide({
      ctx: { commands: { register: () => () => {} } },
      invocation: makeInv('cmd-sub', subAgent),
      proposals,
      apply,
      binding: { projectRoot: wt, worktreeRoot: wt },
      proposalId: 'SP-AUTH-1',
      revision: 1,
      digestOrPrefix: rev.shortCode,
      decision: 'approve',
    })
    assert.equal(subRes.ok, false)
    if (!subRes.ok) assert.equal(subRes.kind, 'untrusted_caller')

    // 2. Non-live agent rejected when registry exists
    const staleAgentRes = await adapter.requestAndDecide({
      ctx: {
        commands: { register: () => () => {} },
        agents: { get: () => undefined },
      },
      invocation: makeInv('cmd-nonlive', rootAgent),
      proposals,
      apply,
      binding: { projectRoot: wt, worktreeRoot: wt },
      proposalId: 'SP-AUTH-1',
      revision: 1,
      digestOrPrefix: rev.shortCode,
      decision: 'approve',
    })
    assert.equal(staleAgentRes.ok, false)
    if (!staleAgentRes.ok) assert.equal(staleAgentRes.kind, 'untrusted_caller')

    // 3. Missing userQuestions fails closed and leaves proposal pending_review
    const noProvRes = await adapter.requestAndDecide({
      ctx: {
        commands: { register: () => () => {} },
        agents: { get: (id) => (id === 'sess-root' ? rootAgent : undefined) },
      },
      invocation: makeInv('cmd-noprov', rootAgent),
      proposals,
      apply,
      binding: { projectRoot: wt, worktreeRoot: wt },
      proposalId: 'SP-AUTH-1',
      revision: 1,
      digestOrPrefix: rev.shortCode,
      decision: 'approve',
    })
    assert.equal(noProvRes.ok, false)
    if (!noProvRes.ok) assert.equal(noProvRes.kind, 'no_user_questions_provider')

    // 4. ASK_CANCELLED leaves proposal pending_review
    const abortedCtx: DshPluginContext = {
      commands: { register: () => () => {} },
      agents: { get: (id) => (id === 'sess-root' ? rootAgent : undefined) },
      userQuestions: {
        async ask() {
          const err = new Error('closed') as Error & { code: string }
          err.code = 'ASK_CANCELLED'
          throw err
        },
      },
    }
    const cancelThrow = await adapter.requestAndDecide({
      ctx: abortedCtx,
      invocation: makeInv('cmd-ask-cancelled', rootAgent),
      proposals,
      apply,
      binding: { projectRoot: wt, worktreeRoot: wt },
      proposalId: 'SP-AUTH-1',
      revision: 1,
      digestOrPrefix: rev.shortCode,
      decision: 'approve',
    })
    assert.equal(cancelThrow.ok, false)
    if (!cancelThrow.ok) assert.equal(cancelThrow.kind, 'approval_unavailable')

    // 5. Clicking cancel option leaves proposal pending_review and disk untouched
    const declineCtx: DshPluginContext = {
      commands: { register: () => () => {} },
      agents: { get: (id) => (id === 'sess-root' ? rootAgent : undefined) },
      userQuestions: {
        async ask({ questions }) {
          assert.equal(questions[0].intent?.kind, 'approval')
          return { answers: [{ id: questions[0].id, selected: ['取消'] }] }
        },
      },
    }
    const declined = await adapter.requestAndDecide({
      ctx: declineCtx,
      invocation: makeInv('cmd-decline', rootAgent),
      proposals,
      apply,
      binding: { projectRoot: wt, worktreeRoot: wt },
      proposalId: 'SP-AUTH-1',
      revision: 1,
      digestOrPrefix: rev.shortCode,
      decision: 'approve',
    })
    assert.equal(declined.ok, false)
    if (!declined.ok) assert.equal(declined.kind, 'cancelled_by_user')
    assert.equal(readFileSync(join(wt, 'spec.md'), 'utf8'), 'Baseline spec\n')

    // 6. Wrong digest fails before opening prompt
    let askCalled = false
    const approveCtx: DshPluginContext = {
      commands: { register: () => () => {} },
      agents: { get: (id) => (id === 'sess-root' ? rootAgent : undefined) },
      userQuestions: {
        async ask({ questions }) {
          askCalled = true
          return { answers: [{ id: questions[0].id, selected: [questions[0].intent!.approve] }] }
        },
      },
    }
    const badDigest = await adapter.requestAndDecide({
      ctx: approveCtx,
      invocation: makeInv('cmd-bad-dig', rootAgent),
      proposals,
      apply,
      binding: { projectRoot: wt, worktreeRoot: wt },
      proposalId: 'SP-AUTH-1',
      revision: 1,
      digestOrPrefix: '0'.repeat(64),
      decision: 'approve',
    })
    assert.equal(badDigest.ok, false)
    assert.equal(askCalled, false)

    // 7. Clicking approve commits decision bound to commandId + digest and applies to disk
    const approved = await adapter.requestAndDecide({
      ctx: approveCtx,
      invocation: makeInv('cmd-approve-1', rootAgent),
      proposals,
      apply,
      binding: { projectRoot: wt, worktreeRoot: wt },
      proposalId: 'SP-AUTH-1',
      revision: 1,
      digestOrPrefix: rev.shortCode,
      decision: 'approve',
      comment: 'LGTM',
    })
    assert.equal(approved.ok, true)
    if (approved.ok) {
      assert.equal(approved.source.commandId, 'cmd-approve-1')
      assert.equal(approved.applyResult?.ok, true)
    }
    assert.equal(readFileSync(join(wt, 'spec.md'), 'utf8'), 'Approved spec\n')

    // 8. Re-running on already decided revision fails without opening card
    askCalled = false
    const repeat = await adapter.requestAndDecide({
      ctx: approveCtx,
      invocation: makeInv('cmd-approve-2', rootAgent),
      proposals,
      apply,
      binding: { projectRoot: wt, worktreeRoot: wt },
      proposalId: 'SP-AUTH-1',
      revision: 1,
      digestOrPrefix: rev.shortCode,
      decision: 'approve',
    })
    assert.equal(repeat.ok, false)
    if (!repeat.ok) assert.equal(repeat.kind, 'already_decided')
    assert.equal(askCalled, false)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
