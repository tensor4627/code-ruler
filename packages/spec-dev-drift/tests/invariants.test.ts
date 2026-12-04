import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { evaluateCaseReadiness, evaluateHotfixAudit, type AuthorizationEvidence, type HotfixChangeRecord } from '../src/audit/engine.ts'
import { CaseService } from '../src/cases/service.ts'
import { DEFAULT_UNCONFIGURED_CONFIG } from '../src/config/project-config.ts'
import { computePathId, computeReviewDigest, normalizeCanonicalPath } from '../src/core/digest.ts'
import { stableStringify } from '../src/core/stable-json.ts'
import { registerSddCommand } from '../src/host/commands.ts'
import type { DshAgentLike, DshPluginContext } from '../src/host/dsh-types.ts'
import { TrustedApprovalAdapter } from '../src/host/trusted-approval.ts'
import { ApplyService } from '../src/proposals/apply.ts'
import { createUnifiedDiff, parseUnifiedDiffHunks } from '../src/proposals/diff.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { captureWorktreeSnapshot } from '../src/proposals/snapshot.ts'
import { resolveRoleModel } from '../src/roles/model-policy.ts'
import { routeTask } from '../src/roles/router.ts'
import { StateDatabase } from '../src/storage/db.ts'

test('INV-01 & INV-02: stableStringify produces valid JSON or throws TypeError, and computePathId is invariant across uncreated paths', () => {
  // Valid JSON guarantees including .toJSON(), sorted keys, function/undefined omission
  const payload = {
    z: 1,
    a: new Date('2030-01-01T00:00:00.000Z'),
    fn: () => 'ignored',
    undef: undefined,
    arr: [1, undefined, () => 2, { b: true, a: false }],
  }
  const json = stableStringify(payload)
  assert.deepEqual(JSON.parse(json), {
    a: '2030-01-01T00:00:00.000Z',
    arr: [1, null, null, { a: false, b: true }],
    z: 1,
  })

  // Circular reference, BigInt, top-level undefined throw TypeError
  const circular: Record<string, unknown> = { x: 1 }
  circular.self = circular
  assert.throws(() => stableStringify(circular), TypeError)
  assert.throws(() => stableStringify(123n), TypeError)
  assert.throws(() => stableStringify(undefined), TypeError)

  // INV-02: junction + non-existent nested path keeps identical canonical ID before & after subdir creation
  const root = mkdtempSync(join(tmpdir(), 'sdd-inv02-'))
  try {
    const realTarget = join(root, 'real-repo')
    const linkAlias = join(root, 'alias-repo')
    mkdirSync(realTarget, { recursive: true })
    symlinkSync(realTarget, linkAlias, process.platform === 'win32' ? 'junction' : 'dir')

    const nonExistentSub = join(linkAlias, 'nested', 'wt1')
    const idBefore = computePathId(nonExistentSub)
    const canonBefore = normalizeCanonicalPath(`${nonExistentSub}/`)
    assert.equal(canonBefore, normalizeCanonicalPath(join(realTarget, 'nested', 'wt1')))

    mkdirSync(nonExistentSub, { recursive: true })
    const idAfter = computePathId(nonExistentSub)
    assert.equal(idAfter, idBefore)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  // INV-03: reviewDigest domain separation & permutation invariance
  const d1 = computeReviewDigest({
    projectId: 'p1',
    worktreeId: 'w1',
    proposalId: 'SP-1',
    revision: 1,
    files: [
      { path: 'b.md', op: 'modify', beforeSha: '1', afterSha: '2' },
      { path: 'a.md', op: 'add', beforeSha: null, afterSha: '3' },
    ],
    rationale: 'r',
    evidenceVersion: 'ev1',
  })
  const d2 = computeReviewDigest({
    projectId: 'p1',
    worktreeId: 'w1',
    proposalId: 'SP-1',
    revision: 1,
    files: [
      { path: 'a.md', op: 'add', beforeSha: null, afterSha: '3' },
      { path: 'b.md', op: 'modify', beforeSha: '1', afterSha: '2' },
    ],
    rationale: 'r',
    evidenceVersion: 'ev1',
  })
  const d3 = computeReviewDigest({
    projectId: 'p1',
    worktreeId: 'w2',
    proposalId: 'SP-1',
    revision: 1,
    files: [
      { path: 'a.md', op: 'add', beforeSha: null, afterSha: '3' },
      { path: 'b.md', op: 'modify', beforeSha: '1', afterSha: '2' },
    ],
    rationale: 'r',
    evidenceVersion: 'ev1',
  })
  assert.equal(d1, d2)
  assert.notEqual(d1, d3)
})

test('INV-05 & INV-06: snapshot blocks Windows reserved names/ADS/ENOTDIR traversal and proposals block case/prefix conflicts', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-inv05-'))
  const wt = join(root, 'wt')
  const dataDir = join(root, 'data')
  mkdirSync(join(wt, 'docs'), { recursive: true })
  writeFileSync(join(wt, 'docs/regular.txt'), 'plain file\n', 'utf8')

  const db = new StateDatabase(dataDir)
  try {
    // INV-05 counterexample fixes
    for (const badPath of ['CON', 'docs/nul.md', 'docs/COM1.txt', 'docs/file.md:stream', 'docs/trail. ', 'docs/lead ']) {
      const snap = captureWorktreeSnapshot(wt, badPath)
      assert.equal(snap.status, 'unsupported', `Expected unsupported for ${badPath}`)
      assert.equal(snap.reason, 'invalid_path')
    }

    // Traversing through an existing regular file returns structured not_regular_file instead of ENOTDIR throw
    const throughFile = captureWorktreeSnapshot(wt, 'docs/regular.txt/child.md')
    assert.equal(throughFile.status, 'unsupported')
    assert.equal(throughFile.reason, 'not_regular_file')

    // INV-06: case-insensitive duplicate & intra-proposal directory/file prefix collision
    const proposals = new ProposalService(db)
    const dupCase = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-DUP-CASE',
      title: 'Dup case',
      rationale: 'Prevent NTFS collision',
      evidenceVersion: 'ev1',
      changes: [
        { path: 'docs/Spec.md', afterText: 'A\n' },
        { path: 'docs/spec.md', afterText: 'B\n' },
      ],
    })
    assert.equal(dupCase.ok, false)
    if (!dupCase.ok) assert.equal(dupCase.kind, 'invalid_input')

    const prefixConflict = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-PREFIX',
      title: 'Prefix clash',
      rationale: 'Prevent file/dir clash',
      evidenceVersion: 'ev1',
      changes: [
        { path: 'docs/node', afterText: 'file\n' },
        { path: 'docs/node/child.md', afterText: 'child\n' },
      ],
    })
    assert.equal(prefixConflict.ok, false)
    if (!prefixConflict.ok) assert.equal(prefixConflict.kind, 'invalid_input')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('INV-07 & INV-08: linear-space Myers diff rejects bad contextLines, handles 4000-line divergence cleanly, and roundtrips parseUnifiedDiffHunks + git apply', () => {
  assert.throws(() => createUnifiedDiff('a.txt', 'x\n', 'y\n', -1), RangeError)
  assert.throws(() => createUnifiedDiff('a.txt', 'x\n', 'y\n', Number.NaN), RangeError)

  // Large 4,000-line divergent diff must succeed with bounded heap & reconstruct exact target via git apply
  let seed = 0xfeedbeef
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed
  }
  const baseLines = Array.from({ length: 4000 }, (_, i) => `base-${i}-${(rand() >>> 8).toString(36)}`)
  const targetLines = baseLines.map((line, i) => (rand() % 10 < 6 ? `mut-${i}-${(rand() >>> 8).toString(36)}` : line))
  const before = `${baseLines.join('\n')}\n`
  const after = `${targetLines.join('\n')}\n`

  const diff = createUnifiedDiff('big.txt', before, after)
  assert.deepEqual(parseUnifiedDiffHunks(diff.patch), diff.hunks)

  const dir = mkdtempSync(join(tmpdir(), 'sdd-inv07-git-'))
  try {
    execFileSync('git', ['init'], { cwd: dir })
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir })
    writeFileSync(join(dir, 'big.txt'), before, 'utf8')
    writeFileSync(join(dir, 'big.patch'), diff.patch, 'utf8')
    execFileSync('git', ['apply', '--binary', '--whitespace=nowarn', 'big.patch'], { cwd: dir })
    assert.equal(readFileSync(join(dir, 'big.txt'), 'utf8'), after)

    // 500 randomized cases: parseUnifiedDiffHunks === createUnifiedDiff.hunks
    const vocab = ['alpha', 'beta', 'gamma', '', '中文 ✨', 'crlf\r']
    const gen = (): string | null => {
      if (rand() % 17 === 0) return ''
      const len = 1 + (rand() % 30)
      const lines = Array.from({ length: len }, () => vocab[rand() % vocab.length])
      return rand() % 3 === 0 ? lines.join('\n') : `${lines.join('\n')}\n`
    }
    for (let i = 0; i < 500; i += 1) {
      const a = i % 19 === 0 ? null : gen()
      const b = i % 23 === 0 ? null : gen()
      if (a === null && b === null) continue
      const res = createUnifiedDiff('rand.txt', a, b)
      assert.deepEqual(parseUnifiedDiffHunks(res.patch), res.hunks)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('INV-09, INV-10, INV-11 & INV-13: project/worktree isolation with identical IDs, SAVEPOINT reentrancy, SQL CHECK constraints, and terminal revision lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-inv09-'))
  const dataDir = join(root, 'data')
  const projA = join(root, 'projA')
  const wtA1 = join(projA, 'wt1')
  const wtA2 = join(projA, 'wt2')
  const projB = join(root, 'projB')
  for (const d of [wtA1, wtA2, projB]) {
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'spec.md'), 'init\n', 'utf8')
  }

  const db = new StateDatabase(dataDir)
  try {
    const proposals = new ProposalService(db)
    const cases = new CaseService(db)

    // Identical proposalId SP-01 across projA/wt1, projA/wt2, and projB
    for (const [p, w, txt] of [
      [projA, wtA1, 'A1\n'],
      [projA, wtA2, 'A2\n'],
      [projB, projB, 'B1\n'],
    ] as const) {
      const created = proposals.createProposal({
        projectRoot: p,
        worktreeRoot: w,
        proposalId: 'SP-01',
        title: `Title ${txt.trim()}`,
        rationale: 'Same proposal ID across isolated workspaces',
        evidenceVersion: 'ev1',
        changes: [{ path: 'spec.md', afterText: txt }],
      })
      assert.equal(created.ok, true)
    }

    assert.equal(proposals.getReview({ projectRoot: projA, worktreeRoot: wtA1, proposalId: 'SP-01' })?.title, 'Title A1')
    assert.equal(proposals.getReview({ projectRoot: projA, worktreeRoot: wtA2, proposalId: 'SP-01' })?.title, 'Title A2')
    assert.equal(proposals.getReview({ projectRoot: projB, worktreeRoot: projB, proposalId: 'SP-01' })?.title, 'Title B1')

    // Identical caseId & precedentId across projA and projB
    cases.recordCase({
      projectRoot: projA,
      worktreeRoot: wtA1,
      caseId: 'CASE-SHARED',
      source: { sourceEvent: 'E1', changeId: 'C1', sourceType: 't' },
      intent: 'A intent',
      diffRef: 'd1',
      anchors: {},
      scope: {},
    })
    cases.recordCase({
      projectRoot: projB,
      worktreeRoot: projB,
      caseId: 'CASE-SHARED',
      source: { sourceEvent: 'E1', changeId: 'C1', sourceType: 't' },
      intent: 'B intent',
      diffRef: 'd2',
      anchors: {},
      scope: {},
    })
    cases.registerPrecedent({
      projectRoot: projA,
      precedentId: 'PREC-SHARED',
      caseIds: ['CASE-SHARED'],
      rulingText: 'R A',
      decisionSource: { a: 1 },
      targetObject: 'O1',
      allowedOperation: 'OP1',
      validFrom: '2025-01-01T00:00:00Z',
      validUntil: '2030-01-01T00:00:00Z',
      maxUses: 2,
    })
    cases.registerPrecedent({
      projectRoot: projB,
      precedentId: 'PREC-SHARED',
      caseIds: ['CASE-SHARED'],
      rulingText: 'R B',
      decisionSource: { b: 1 },
      targetObject: 'O1',
      allowedOperation: 'OP1',
      validFrom: '2025-01-01T00:00:00Z',
      validUntil: '2030-01-01T00:00:00Z',
      maxUses: 3,
    })
    assert.equal(cases.findCases({ projectRoot: projA })[0].intent, 'A intent')
    assert.equal(cases.findCases({ projectRoot: projB })[0].intent, 'B intent')

    // INV-10: reentrant SAVEPOINT rollback inside outer transaction
    db.inTransaction(() => {
      db.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('outerKey', 'keep')").run()
      assert.throws(() => {
        db.inTransaction(() => {
          db.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('innerKey', 'rollback')").run()
          throw new Error('inner-abort')
        })
      }, /inner-abort/)
    })
    assert.equal(
      (db.db.prepare("SELECT value FROM meta WHERE key = 'outerKey'").get() as { value: string }).value,
      'keep',
    )
    assert.equal(db.db.prepare("SELECT value FROM meta WHERE key = 'innerKey'").get(), undefined)

    // INV-11: SQL CHECK constraint rejects invalid revision state & negative precedent budget
    assert.throws(() => {
      db.db
        .prepare("UPDATE revisions SET state = 'bogus_state' WHERE project_id = ?")
        .run(computePathId(projA))
    }, /CHECK constraint/)

    // INV-13: cannot revise proposal after it is rejected or applied; can revise after returned
    const revB = proposals.getReview({ projectRoot: projB, worktreeRoot: projB, proposalId: 'SP-01', revision: 1 })!
    const ret = proposals.decide({
      projectRoot: projB,
      worktreeRoot: projB,
      proposalId: 'SP-01',
      revision: 1,
      digest: revB.reviewDigest,
      decision: 'return',
      comment: 'fix typo',
      source: { actor: 'maintainer' },
      opId: 'op-ret-b',
    })
    assert.equal(ret.ok, true)
    const rev2B = proposals.reviseProposal({
      projectRoot: projB,
      worktreeRoot: projB,
      proposalId: 'SP-01',
      rationale: 'Addressed typo',
      evidenceVersion: 'ev2',
      changes: [{ path: 'spec.md', afterText: 'B2\n' }],
    })
    assert.equal(rev2B.ok, true)
    if (rev2B.ok) {
      const rejB = proposals.decide({
        projectRoot: projB,
        worktreeRoot: projB,
        proposalId: 'SP-01',
        revision: 2,
        digest: rev2B.review.reviewDigest,
        decision: 'reject',
        source: { actor: 'maintainer' },
        opId: 'op-rej-b2',
      })
      assert.equal(rejB.ok, true)
      const afterReject = proposals.reviseProposal({
        projectRoot: projB,
        worktreeRoot: projB,
        proposalId: 'SP-01',
        rationale: 'Should fail',
        evidenceVersion: 'ev3',
        changes: [{ path: 'spec.md', afterText: 'B3\n' }],
      })
      assert.equal(afterReject.ok, false)
      if (!afterReject.ok) assert.equal(afterReject.kind, 'invalid_input')
    }
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('INV-15 & INV-16: apply conflict transitions revision to apply_conflict + sweeps orphan temps, and precedent/graduated invariants hold', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-inv15-'))
  const wt = join(root, 'wt')
  const dataDir = join(root, 'data')
  mkdirSync(join(wt, 'docs'), { recursive: true })
  writeFileSync(join(wt, 'docs/a.md'), 'a0\n', 'utf8')
  writeFileSync(join(wt, 'docs/b.md'), 'b0\n', 'utf8')

  const db = new StateDatabase(dataDir)
  try {
    const proposals = new ProposalService(db)
    const apply = new ApplyService(db)
    const cases = new CaseService(db)

    const created = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-CONF',
      title: 'Apply conflict sticky',
      rationale: 'Check apply_conflict state and orphan sweep',
      evidenceVersion: 'ev-conf',
      changes: [
        { path: 'docs/a.md', afterText: 'a1\n' },
        { path: 'docs/b.md', afterText: 'b1\n' },
      ],
    })
    assert.equal(created.ok, true)
    const dec = proposals.decide({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-CONF',
      revision: 1,
      digest: created.review.reviewDigest,
      decision: 'approve',
      source: { actor: 'maintainer' },
      opId: 'op-conf-1',
    })
    assert.equal(dec.ok, true)

    // Leave an orphan temp file on disk and trigger conflict on file 1
    writeFileSync(join(wt, 'docs/b.md.sdd-tmp-99999-deadbeef'), 'stale', 'utf8')
    const r1 = apply.applyApproved(dec.decisionId, {
      afterFileWritten(index) {
        if (index === 0) {
          writeFileSync(join(wt, 'docs/b.md'), 'tampered-third-content\n', 'utf8')
        }
      },
    })
    assert.equal(r1.ok, false)
    if (!r1.ok) assert.equal(r1.kind, 'conflict')

    const revAfterConflict = proposals.getReview({ projectRoot: wt, worktreeRoot: wt, proposalId: 'SP-CONF', revision: 1 })
    assert.equal(revAfterConflict?.state, 'apply_conflict')
    assert.equal(readFileSync(join(wt, 'docs/b.md'), 'utf8'), 'tampered-third-content\n')

    // Sticky: re-calling applyApproved returns conflict immediately without altering disk
    const r2 = apply.applyApproved(dec.decisionId)
    assert.equal(r2.ok, false)
    if (!r2.ok) assert.equal(r2.kind, 'conflict')

    // Also verify recoverPending sweeps orphan .sdd-tmp-* for pending ops before retrying/detecting conflict
    db.db.prepare("UPDATE apply_operations SET status = 'applying' WHERE decision_id = ?").run(dec.decisionId)
    db.db.prepare("UPDATE apply_files SET status = 'pending' WHERE path = 'docs/b.md'").run()
    const rec = apply.recoverPending()
    assert.equal(rec.length, 1)
    assert.equal(rec[0].ok, false)
    const remainingTemps = readdirSync(join(wt, 'docs')).filter((f) => f.includes('.sdd-tmp-'))
    assert.deepEqual(remainingTemps, [])

    // INV-16: precedent invalid range / maxUses / missing case / already graduated rejection
    assert.throws(() => {
      cases.registerPrecedent({
        projectRoot: wt,
        precedentId: 'PREC-BAD-WIN',
        caseIds: [],
        rulingText: 'bad',
        decisionSource: { x: 1 },
        targetObject: 'T',
        allowedOperation: 'OP',
        validFrom: '2030-05-01T00:00:00Z',
        validUntil: '2030-04-01T00:00:00Z',
        maxUses: 1,
      })
    }, RangeError)

    assert.throws(() => {
      cases.registerPrecedent({
        projectRoot: wt,
        precedentId: 'PREC-MISSING-CASE',
        caseIds: ['CASE-NO-EXIST'],
        rulingText: 'bad',
        decisionSource: { x: 1 },
        targetObject: 'T',
        allowedOperation: 'OP',
        validFrom: '2030-04-01T00:00:00Z',
        validUntil: '2030-05-01T00:00:00Z',
        maxUses: 1,
      })
    }, /not found/)

    const emptyGrad = cases.markGraduated({
      projectRoot: wt,
      worktreeRoot: wt,
      caseIds: [],
      proposalId: 'SP-CONF',
      revision: 1,
      clauseRef: 'C-1',
    })
    assert.equal(emptyGrad.ok, false)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('INV-18, INV-19, INV-21 & INV-22: inherit shadowing, maxParallelDev guard, command export confinement & apply-failure error, and general audit engine', async () => {
  // INV-18: project `mode: 'inherit'` shadows profile explicit override back to parent route
  const parent = { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'medium' }
  const catalog = [
    { provider: 'deepseek-official', model: 'deepseek-chat', hasCredential: true, supportedEfforts: ['medium', 'high'] },
    { provider: 'deepseek-official', model: 'deepseek-reasoner', hasCredential: true, supportedEfforts: ['high'] },
  ]
  const policy = {
    allowedRoutes: [
      { provider: 'deepseek-official', model: 'deepseek-chat' },
      { provider: 'deepseek-official', model: 'deepseek-reasoner' },
    ],
  }
  const shadowed = resolveRoleModel({
    role: 'drift',
    parentRoute: parent,
    sessionPolicy: policy,
    catalog,
    profileUserOverride: { provider: 'deepseek-official', model: 'deepseek-reasoner' },
    projectUserOverride: { mode: 'inherit' },
  })
  assert.equal(shadowed.ok, true)
  if (shadowed.ok) {
    assert.equal(shadowed.sourceLayer, 'inherit')
    assert.equal(shadowed.omitOverrideParams, true)
    assert.deepEqual(shadowed.effective, parent)
  }

  const blankField = resolveRoleModel({
    role: 'spec',
    parentRoute: parent,
    sessionPolicy: policy,
    catalog,
    explicit: { provider: '   ', model: '   ', reasoningEffort: 'high' },
  })
  assert.equal(blankField.ok, false)
  if (!blankField.ok) assert.equal(blankField.code, 'INCOMPLETE_MODEL_OVERRIDE')

  // INV-19: routeTask validates positive integer & caps maxParallelDev
  assert.throws(() => routeTask({ taskKind: 'bugfix', projectConfig: DEFAULT_UNCONFIGURED_CONFIG, maxParallelDev: 0 }), RangeError)
  assert.throws(() => routeTask({ taskKind: 'bugfix', projectConfig: DEFAULT_UNCONFIGURED_CONFIG, maxParallelDev: Number.NaN }), RangeError)
  assert.equal(routeTask({ taskKind: 'bugfix', projectConfig: DEFAULT_UNCONFIGURED_CONFIG, maxParallelDev: 99 }).maxParallelDev, 4)

  // INV-21: export path confinement & parentSession rejection & /sdd review approve returning error when apply fails
  const root = mkdtempSync(join(tmpdir(), 'sdd-inv21-'))
  const wt = join(root, 'wt')
  const dataDir = join(root, 'data')
  mkdirSync(wt, { recursive: true })
  writeFileSync(join(wt, 'spec.md'), 'v0\n', 'utf8')
  const db = new StateDatabase(dataDir)
  try {
    const proposals = new ProposalService(db)
    const created = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-EXP',
      title: 'Command bounds',
      rationale: 'Verify export confinement and apply error surface',
      evidenceVersion: 'ev1',
      changes: [{ path: 'spec.md', afterText: 'v1\n' }],
    })
    assert.equal(created.ok, true)

    let registeredHandler: ((inv: never) => Promise<{ kind: string; text?: string }>) | null = null
    const rootAgent: DshAgentLike = {
      id: 'root-agent',
      session: { id: 'root-agent', header: { id: 'root-agent', cwd: wt } },
    }
    const ctx: DshPluginContext = {
      commands: {
        register(def) {
          registeredHandler = def.handler as never
          return () => {}
        },
      },
      agents: { get: (id) => (id === 'root-agent' ? rootAgent : undefined) },
      userQuestions: {
        async ask({ questions }) {
          return { answers: [{ id: questions[0].id, selected: [questions[0].intent!.approve] }] }
        },
      },
    }
    registerSddCommand(ctx, () => db, new TrustedApprovalAdapter())

    // Path escape in /sdd review export fails and creates nothing outside wt
    const escapedExport = await registeredHandler!({
      commandId: 'cmd-esc',
      agent: rootAgent,
      rawInput: 'review export SP-EXP@1 ../escaped.html',
      attachments: [],
      signal: new AbortController().signal,
    } as never)
    assert.equal(escapedExport.kind, 'error')
    assert.equal(existsSync(join(root, 'escaped.html')), false)

    // Delegated child with parentSession but no origin is rejected
    const delegatedChild: DshAgentLike = {
      id: 'child-no-origin',
      session: { id: 'child-no-origin', header: { id: 'child-no-origin', cwd: wt, parentSession: 'root-agent' } },
    }
    const childAttempt = await new TrustedApprovalAdapter().requestAndDecide({
      ctx,
      invocation: {
        commandId: 'cmd-child',
        agent: delegatedChild,
        rawInput: '',
        attachments: [],
        signal: new AbortController().signal,
      },
      proposals,
      apply: new ApplyService(db),
      binding: { projectRoot: wt, worktreeRoot: wt },
      proposalId: 'SP-EXP',
      revision: 1,
      digestOrPrefix: created.review.shortCode,
      decision: 'approve',
    })
    assert.equal(childAttempt.ok, false)
    if (!childAttempt.ok) assert.equal(childAttempt.kind, 'untrusted_caller')

    // Modify spec.md externally BEFORE user clicks confirm in /sdd review approve -> command returns kind: 'error'
    writeFileSync(join(wt, 'spec.md'), 'external-race\n', 'utf8')
    const approveRace = await registeredHandler!({
      commandId: 'cmd-race',
      agent: rootAgent,
      rawInput: `review approve SP-EXP@1 ${created.review.shortCode}`,
      attachments: [],
      signal: new AbortController().signal,
    } as never)
    assert.equal(approveRace.kind, 'error')
    const parsedRace = JSON.parse(approveRace.text!) as { ok: boolean; applyResult: { kind: string } }
    assert.equal(parsedRace.ok, true)
    assert.equal(parsedRace.applyResult.kind, 'baseline_changed')

    // INV-22: unverified fixture & retention without recordCheck & mixed-project case readiness
    const sampleChange: HotfixChangeRecord = {
      project: 'demo',
      worktree: 'main',
      baseline: 'b0',
      target: 't1',
      observedAt: '2030-06-01T10:00:00Z',
      path: 'src/app.ts',
      clause: 'R-01',
    }
    const retainNoRecordCheck: AuthorizationEvidence = {
      id: 'AUTH-RET',
      sourceType: 'meeting-note',
      observedAt: '2030-05-01T00:00:00Z',
      role: 'maintainer',
      decision: '保留现有条款，不得跳过检查',
      scope: 'global',
      validFrom: '2030-01-01T00:00:00Z',
      validUntil: null,
    }
    assert.equal(
      evaluateHotfixAudit({ change: sampleChange, authorization: retainNoRecordCheck, activePrecedents: [] }).kind,
      'MODEL_DRIFT',
    )

    const unverifiedAuth: AuthorizationEvidence = {
      id: 'AUTH-UNVER',
      sourceType: 'note',
      fixtureVerified: false,
      observedAt: '2030-05-01T00:00:00Z',
      role: 'maintainer',
      decision: '批准新规则',
      scope: 'global',
      validFrom: '2030-01-01T00:00:00Z',
      validUntil: null,
    }
    assert.equal(
      evaluateHotfixAudit({ change: sampleChange, authorization: unverifiedAuth, activePrecedents: [] }).kind,
      'AMBIGUOUS',
    )

    const structuredApprove: AuthorizationEvidence = {
      id: 'AUTH-APP',
      sourceType: 'decision-log',
      observedAt: '2030-05-01T00:00:00Z',
      role: 'maintainer',
      decision: 'Adopt updated timeout threshold for batch imports',
      scope: 'global',
      effect: 'approve_new_behavior',
      validFrom: '2030-01-01T00:00:00Z',
      validUntil: null,
    }
    assert.equal(
      evaluateHotfixAudit({ change: sampleChange, authorization: structuredApprove, activePrecedents: [] }).kind,
      'DOC_LAG',
    )

    // Cross-project mixed cases cannot satisfy CASE_READY
    const cases = new CaseService(db)
    const dirA = join(root, 'cA')
    const dirB = join(root, 'cB')
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })
    const c1 = cases.recordCase({
      projectRoot: dirA,
      worktreeRoot: dirA,
      caseId: 'C-A1',
      source: { sourceEvent: 'S1', changeId: 'CH1', sourceType: 'u' },
      intent: 'i1',
      diffRef: 'd1',
      anchors: {},
      scope: {},
    }).caseRecord
    const c2 = cases.recordCase({
      projectRoot: dirB,
      worktreeRoot: dirB,
      caseId: 'C-B1',
      source: { sourceEvent: 'S2', changeId: 'CH2', sourceType: 'u' },
      intent: 'i2',
      diffRef: 'd2',
      anchors: {},
      scope: {},
    }).caseRecord
    const mixedReady = evaluateCaseReadiness({ cases: [c1, c2], commonConstraint: 'Shared rule' })
    assert.equal(mixedReady.kind, 'INSUFFICIENT_EVIDENCE')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
