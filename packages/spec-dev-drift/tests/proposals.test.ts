import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { computePathId } from '../src/core/digest.ts'
import { ApplyService, renameWithRetry } from '../src/proposals/apply.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'

test('dirty worktree preserved, unrelated edits allowed, baseline change blocks apply, and reject leaves files untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-prop-'))
  const dataDir = join(root, 'data')
  const wt = join(root, 'repo')
  mkdirSync(join(wt, 'docs'), { recursive: true })

  const db = new StateDatabase(dataDir)
  const proposals = new ProposalService(db)
  const apply = new ApplyService(db)

  try {
    // Dirty uncommitted workspace content at proposal creation
    const dirtyContent = '# Product\nUser dirty uncommitted line\n'
    writeFileSync(join(wt, 'docs/product.md'), dirtyContent, 'utf8')
    writeFileSync(join(wt, 'docs/unrelated.md'), 'initial unrelated\n', 'utf8')

    const created = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-01',
      title: 'Update product spec',
      rationale: 'Add confirmation rule',
      evidenceVersion: 'ev-1',
      changes: [{ path: 'docs/product.md', afterText: '# Product\nUser dirty uncommitted line\nRequire confirm.\n' }],
    })
    assert.equal(created.ok, true)
    assert.ok(created.review.combinedPatch.includes(' User dirty uncommitted line'))

    // Modify an unrelated file before deciding/applying: must still succeed!
    writeFileSync(join(wt, 'docs/unrelated.md'), 'edited unrelated\n', 'utf8')

    const dec = proposals.decide({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-01',
      revision: 1,
      digest: created.review.reviewDigest,
      decision: 'approve',
      source: { actor: 'maintainer', channel: 'test' },
      opId: 'op-1',
    })
    assert.equal(dec.ok, true)

    // Duplicate opId with identical binding is idempotent
    const decDup = proposals.decide({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-01',
      revision: 1,
      digest: created.review.reviewDigest,
      decision: 'approve',
      source: { actor: 'maintainer', channel: 'test' },
      opId: 'op-1',
    })
    assert.equal(decDup.ok, true)
    assert.equal(decDup.idempotent, true)
    assert.equal(decDup.decisionId, dec.decisionId)

    // Duplicate opId with altered decision or proposal returns op_id_conflict
    const decConflictOp = proposals.decide({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-01',
      revision: 1,
      digest: created.review.reviewDigest,
      decision: 'reject',
      source: { actor: 'maintainer', channel: 'test' },
      opId: 'op-1',
    })
    assert.equal(decConflictOp.ok, false)
    assert.equal(decConflictOp.kind, 'op_id_conflict')

    const applied = apply.applyApproved(dec.decisionId)
    assert.equal(applied.ok, true)
    const afterApplyView = proposals.getReview({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-01',
      revision: 1,
    })
    assert.equal(afterApplyView?.applyOperation?.status, 'applied')
    assert.equal(afterApplyView?.applyOperation?.files[0]?.status, 'done')

    // Live WAL VACUUM INTO backup captures committed data before closing primary DB
    const backupFile = db.backup('live-wal')
    const backupDb = new DatabaseSync(backupFile, { readOnly: true })
    const backupRev = backupDb
      .prepare("SELECT state FROM revisions WHERE proposal_id = 'SP-01' AND revision = 1")
      .get() as { state: string } | undefined
    backupDb.close()
    assert.equal(backupRev?.state, 'applied')
    assert.equal(
      readFileSync(join(wt, 'docs/product.md'), 'utf8'),
      '# Product\nUser dirty uncommitted line\nRequire confirm.\n',
    )
    assert.equal(readFileSync(join(wt, 'docs/unrelated.md'), 'utf8'), 'edited unrelated\n')

    // Reject path leaves files untouched & baseline_changed protects external edits
    const p2 = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-02',
      title: 'Rejected change',
      rationale: 'Should not write',
      evidenceVersion: 'ev-2',
      changes: [{ path: 'docs/product.md', afterText: 'REJECTED\n' }],
    })
    assert.equal(p2.ok, true)
    const rej = proposals.decide({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-02',
      revision: 1,
      digest: p2.review.reviewDigest,
      decision: 'reject',
      comment: 'No',
      source: { actor: 'maintainer', channel: 'test' },
      opId: 'op-rej-1',
    })
    assert.equal(rej.ok, true)
    assert.equal(rej.state, 'rejected')
    assert.equal(
      readFileSync(join(wt, 'docs/product.md'), 'utf8'),
      '# Product\nUser dirty uncommitted line\nRequire confirm.\n',
    )

    // Baseline change before applyApproved
    const p3 = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-03',
      title: 'Baseline race',
      rationale: 'Check preflight',
      evidenceVersion: 'ev-3',
      changes: [{ path: 'docs/product.md', afterText: 'NEW TARGET\n' }],
    })
    assert.equal(p3.ok, true)
    const d3 = proposals.decide({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-03',
      revision: 1,
      digest: p3.review.reviewDigest,
      decision: 'approve',
      source: { actor: 'maintainer', channel: 'test' },
      opId: 'op-3',
    })
    assert.equal(d3.ok, true)
    writeFileSync(join(wt, 'docs/product.md'), 'EXTERNAL EDIT\n', 'utf8')
    const app3 = apply.applyApproved(d3.decisionId)
    assert.equal(app3.ok, false)
    assert.equal(app3.kind, 'baseline_changed')
    assert.equal(readFileSync(join(wt, 'docs/product.md'), 'utf8'), 'EXTERNAL EDIT\n')
    assert.equal(
      proposals.getReview({ projectRoot: wt, worktreeRoot: wt, proposalId: 'SP-03', revision: 1 })?.state,
      'baseline_changed',
    )
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('stale revisions cannot be approved, short codes enforce >=8 hex chars, and projects/worktrees are isolated', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-iso-'))
  const dataDir = join(root, 'data')
  const projA = join(root, 'projA')
  const wtA1 = join(projA, 'wt1')
  const wtA2 = join(projA, 'wt2')
  const projB = join(root, 'projB')
  mkdirSync(wtA1, { recursive: true })
  mkdirSync(wtA2, { recursive: true })
  mkdirSync(projB, { recursive: true })

  writeFileSync(join(wtA1, 'doc.md'), 'A1\n', 'utf8')
  writeFileSync(join(wtA2, 'doc.md'), 'A2\n', 'utf8')
  writeFileSync(join(projB, 'doc.md'), 'B\n', 'utf8')

  let db = new StateDatabase(dataDir)
  try {
    const proposals = new ProposalService(db)

    const rev1 = proposals.createProposal({
      projectRoot: projA,
      worktreeRoot: wtA1,
      proposalId: 'SP-A1',
      title: 'A1 prop',
      rationale: 'r1',
      evidenceVersion: 'e1',
      changes: [{ path: 'doc.md', afterText: 'A1-v1\n' }],
    })
    assert.equal(rev1.ok, true)

    const rev2 = proposals.reviseProposal({
      projectRoot: projA,
      worktreeRoot: wtA1,
      proposalId: 'SP-A1',
      rationale: 'r2',
      evidenceVersion: 'e2',
      changes: [{ path: 'doc.md', afterText: 'A1-v2\n' }],
    })
    assert.equal(rev2.ok, true)
    assert.equal(rev2.review.revision, 2)

    // Old revision 1 was superseded and cannot be decided
    const staleTry = proposals.decide({
      projectRoot: projA,
      worktreeRoot: wtA1,
      proposalId: 'SP-A1',
      revision: 1,
      digest: rev1.review.reviewDigest,
      decision: 'approve',
      source: { actor: 'maintainer', channel: 'test' },
      opId: 'op-stale',
    })
    assert.equal(staleTry.ok, false)
    assert.equal(staleTry.kind, 'stale')

    // Wrong digest cannot approve revision 2
    const badDigest = proposals.decide({
      projectRoot: projA,
      worktreeRoot: wtA1,
      proposalId: 'SP-A1',
      revision: 2,
      digest: rev1.review.reviewDigest,
      decision: 'approve',
      source: { actor: 'maintainer', channel: 'test' },
      opId: 'op-bad-digest',
    })
    assert.equal(badDigest.ok, false)
    assert.equal(badDigest.kind, 'digest_mismatch')

    // Short code < 8 chars returns ambiguous; 8 chars resolves
    const shortBad = proposals.resolveShortCode({
      projectRoot: projA,
      worktreeRoot: wtA1,
      prefix: rev2.review.reviewDigest.slice(0, 7),
    })
    assert.equal(shortBad.ok, false)
    assert.equal(shortBad.kind, 'ambiguous')

    const shortOk = proposals.resolveShortCode({
      projectRoot: projA,
      worktreeRoot: wtA1,
      prefix: rev2.review.shortCode,
    })
    assert.equal(shortOk.ok, true)
    assert.equal(shortOk.revision, 2)

    // 8-char prefix collision within same project/worktree returns ambiguous; full 64-char resolves
    const pIdA = computePathId(projA)
    const wtIdA1 = computePathId(wtA1)
    const prefix8 = 'deadbeef'
    const fullDigest1 = `${prefix8}${'1'.repeat(56)}`
    const fullDigest2 = `${prefix8}${'2'.repeat(56)}`
    const now = new Date().toISOString()
    db.inTransaction(() => {
      for (const [idx, dig] of [
        ['SP-COLL-1', fullDigest1],
        ['SP-COLL-2', fullDigest2],
      ] as const) {
        db.db
          .prepare(
            `INSERT INTO proposals (proposal_id, project_id, worktree_id, title, current_revision, created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, ?, ?)`,
          )
          .run(idx, pIdA, wtIdA1, idx, now, now)
        db.db
          .prepare(
            `INSERT INTO revisions (revision_id, proposal_id, project_id, worktree_id, revision, state, rationale, evidence_version, review_digest, short_code, created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, 'pending_review', 'r', 'e', ?, ?, ?, ?)`,
          )
          .run(`${idx}@1`, idx, pIdA, wtIdA1, dig, prefix8, now, now)
      }
    })
    const collRes = proposals.resolveShortCode({ projectRoot: projA, worktreeRoot: wtA1, prefix: prefix8 })
    assert.equal(collRes.ok, false)
    assert.equal(collRes.kind, 'ambiguous')
    const fullRes = proposals.resolveShortCode({ projectRoot: projA, worktreeRoot: wtA1, prefix: fullDigest2 })
    assert.equal(fullRes.ok, true)
    assert.equal(fullRes.proposalId, 'SP-COLL-2')

    // Isolation: wtA2 and projB cannot see SP-A1
    assert.equal(proposals.listProposals({ projectRoot: projA, worktreeRoot: wtA2 }).length, 0)
    assert.equal(proposals.listProposals({ projectRoot: projB, worktreeRoot: projB }).length, 0)
    assert.equal(
      proposals.getReview({ projectRoot: projA, worktreeRoot: wtA2, proposalId: 'SP-A1' }),
      null,
    )

    // Close and reopen DB preserves data
    db.close()
    db = new StateDatabase(dataDir)
    const reopened = new ProposalService(db)
    const loaded = reopened.getReview({ projectRoot: projA, worktreeRoot: wtA1, proposalId: 'SP-A1', revision: 2 })
    assert.ok(loaded)
    assert.equal(loaded.reviewDigest, rev2.review.reviewDigest)
    assert.equal(
      reopened.getReview({ projectRoot: projA, worktreeRoot: wtA1, proposalId: 'SP-A1', revision: 1 })?.state,
      'superseded',
    )
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('renameWithRetry retries up to 3 times on EPERM before succeeding or failing', () => {
  let attempts = 0
  renameWithRetry('a', 'b', () => {
    attempts += 1
    if (attempts < 4) {
      const err = new Error('locked') as Error & { code?: string }
      err.code = 'EPERM'
      throw err
    }
  })
  assert.equal(attempts, 4)

  let failAttempts = 0
  assert.throws(() => {
    renameWithRetry('a', 'b', () => {
      failAttempts += 1
      const err = new Error('still locked') as Error & { code?: string }
      err.code = 'EPERM'
      throw err
    })
  }, /still locked/)
  assert.equal(failAttempts, 4)
})
