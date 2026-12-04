import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ApplyService } from '../src/proposals/apply.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'

const helpersDir = join(dirname(fileURLToPath(import.meta.url)), 'helpers')

function runNodeScript(scriptPath: string, args: string[]): Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('exit', (code, signal) => {
      resolve({ code, signal, stdout, stderr })
    })
  })
}

test('two concurrent child processes submitting conflicting decisions yield exactly one winner', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-conc-'))
  const dataDir = join(root, 'data')
  const wt = join(root, 'repo')
  mkdirSync(wt, { recursive: true })
  writeFileSync(join(wt, 'spec.md'), 'before\n', 'utf8')

  const db = new StateDatabase(dataDir)
  const proposals = new ProposalService(db)
  const created = proposals.createProposal({
    projectRoot: wt,
    worktreeRoot: wt,
    proposalId: 'SP-CONC',
    title: 'Concurrent test',
    rationale: 'Test BEGIN IMMEDIATE',
    evidenceVersion: 'ev-c',
    changes: [{ path: 'spec.md', afterText: 'after\n' }],
  })
  assert.equal(created.ok, true)
  db.close()

  try {
    const script = join(helpersDir, 'concurrent-decide.ts')
    const [r1, r2] = await Promise.all([
      runNodeScript(script, [
        dataDir,
        wt,
        wt,
        'SP-CONC',
        '1',
        created.review.reviewDigest,
        'approve',
        'op-conc-approve',
      ]),
      runNodeScript(script, [
        dataDir,
        wt,
        wt,
        'SP-CONC',
        '1',
        created.review.reviewDigest,
        'reject',
        'op-conc-reject',
      ]),
    ])

    assert.equal(r1.code, 0, r1.stderr)
    assert.equal(r2.code, 0, r2.stderr)

    const j1 = JSON.parse(r1.stdout.trim())
    const j2 = JSON.parse(r2.stdout.trim())
    const winners = [j1, j2].filter((x) => x.ok === true)
    const losers = [j1, j2].filter((x) => x.ok === false)

    assert.equal(winners.length, 1)
    assert.equal(losers.length, 1)
    assert.equal(losers[0].kind, 'already_decided')

    const reopened = new StateDatabase(dataDir)
    const view = new ProposalService(reopened).getReview({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-CONC',
      revision: 1,
    })
    assert.equal(view?.state, winners[0].state)
    reopened.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('SIGKILL crash recovery after decision commit and after first file write, plus third-content conflict', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-crash-'))
  const crashScript = join(helpersDir, 'crash-apply.ts')

  try {
    // 1. Crash immediately after decision/apply_operation commit (before writing any file)
    {
      const dataDir = join(root, 'd1')
      const wt = join(root, 'w1')
      mkdirSync(wt, { recursive: true })
      writeFileSync(join(wt, 'a.txt'), 'a-before\n', 'utf8')
      writeFileSync(join(wt, 'b.txt'), 'b-before\n', 'utf8')

      const db = new StateDatabase(dataDir)
      const proposals = new ProposalService(db)
      const created = proposals.createProposal({
        projectRoot: wt,
        worktreeRoot: wt,
        proposalId: 'SP-C1',
        title: 'Crash 1',
        rationale: 'crash after decision',
        evidenceVersion: 'ev-c1',
        changes: [
          { path: 'a.txt', afterText: 'a-after\n' },
          { path: 'b.txt', afterText: 'b-after\n' },
        ],
      })
      assert.equal(created.ok, true)
      const dec = proposals.decide({
        projectRoot: wt,
        worktreeRoot: wt,
        proposalId: 'SP-C1',
        revision: 1,
        digest: created.review.reviewDigest,
        decision: 'approve',
        source: { actor: 'test', channel: 'test' },
        opId: 'op-c1',
      })
      assert.equal(dec.ok, true)
      db.close()

      const res = await runNodeScript(crashScript, [dataDir, dec.decisionId, 'after-decision'])
      assert.notEqual(res.code, 0)
      // Files still at baseline before recovery
      assert.equal(readFileSync(join(wt, 'a.txt'), 'utf8'), 'a-before\n')
      assert.equal(readFileSync(join(wt, 'b.txt'), 'utf8'), 'b-before\n')

      const reopened = new StateDatabase(dataDir)
      const recovered = new ApplyService(reopened).recoverPending()
      assert.equal(recovered.length, 1)
      assert.equal(recovered[0].ok, true)
      if (recovered[0].ok) {
        assert.equal(recovered[0].filesWrittenCount, 2)
        assert.equal(recovered[0].verifiedDoneCount, 2)
      }
      assert.equal(readFileSync(join(wt, 'a.txt'), 'utf8'), 'a-after\n')
      assert.equal(readFileSync(join(wt, 'b.txt'), 'utf8'), 'b-after\n')
      reopened.close()
    }

    // 2. Crash immediately after writing file 0 (only file 1 should be written on recovery)
    {
      const dataDir = join(root, 'd2')
      const wt = join(root, 'w2')
      mkdirSync(wt, { recursive: true })
      writeFileSync(join(wt, 'a.txt'), 'a-before\n', 'utf8')
      writeFileSync(join(wt, 'b.txt'), 'b-before\n', 'utf8')

      const db = new StateDatabase(dataDir)
      const proposals = new ProposalService(db)
      const created = proposals.createProposal({
        projectRoot: wt,
        worktreeRoot: wt,
        proposalId: 'SP-C2',
        title: 'Crash 2',
        rationale: 'crash after file 0',
        evidenceVersion: 'ev-c2',
        changes: [
          { path: 'a.txt', afterText: 'a-after\n' },
          { path: 'b.txt', afterText: 'b-after\n' },
        ],
      })
      assert.equal(created.ok, true)
      const dec = proposals.decide({
        projectRoot: wt,
        worktreeRoot: wt,
        proposalId: 'SP-C2',
        revision: 1,
        digest: created.review.reviewDigest,
        decision: 'approve',
        source: { actor: 'test', channel: 'test' },
        opId: 'op-c2',
      })
      assert.equal(dec.ok, true)
      db.close()

      const res = await runNodeScript(crashScript, [dataDir, dec.decisionId, 'after-file'])
      assert.notEqual(res.code, 0)
      assert.equal(readFileSync(join(wt, 'a.txt'), 'utf8'), 'a-after\n')
      assert.equal(readFileSync(join(wt, 'b.txt'), 'utf8'), 'b-before\n')

      const reopened = new StateDatabase(dataDir)
      const recovered = new ApplyService(reopened).recoverPending()
      assert.equal(recovered.length, 1)
      assert.equal(recovered[0].ok, true)
      if (recovered[0].ok) {
        assert.equal(recovered[0].filesWrittenCount, 1)
        assert.equal(recovered[0].verifiedDoneCount, 2)
      }
      assert.equal(readFileSync(join(wt, 'b.txt'), 'utf8'), 'b-after\n')
      reopened.close()
    }

    // 3. Crash after file 0, tamper file 1 with third content: recovery must report conflict and preserve third content
    {
      const dataDir = join(root, 'd3')
      const wt = join(root, 'w3')
      mkdirSync(wt, { recursive: true })
      writeFileSync(join(wt, 'a.txt'), 'a-before\n', 'utf8')
      writeFileSync(join(wt, 'b.txt'), 'b-before\n', 'utf8')

      const db = new StateDatabase(dataDir)
      const proposals = new ProposalService(db)
      const created = proposals.createProposal({
        projectRoot: wt,
        worktreeRoot: wt,
        proposalId: 'SP-C3',
        title: 'Crash 3 conflict',
        rationale: 'third content check',
        evidenceVersion: 'ev-c3',
        changes: [
          { path: 'a.txt', afterText: 'a-after\n' },
          { path: 'b.txt', afterText: 'b-after\n' },
        ],
      })
      assert.equal(created.ok, true)
      const dec = proposals.decide({
        projectRoot: wt,
        worktreeRoot: wt,
        proposalId: 'SP-C3',
        revision: 1,
        digest: created.review.reviewDigest,
        decision: 'approve',
        source: { actor: 'test', channel: 'test' },
        opId: 'op-c3',
      })
      assert.equal(dec.ok, true)
      db.close()

      const res = await runNodeScript(crashScript, [dataDir, dec.decisionId, 'after-file'])
      assert.notEqual(res.code, 0)
      writeFileSync(join(wt, 'b.txt'), 'third-party-content\n', 'utf8')

      const reopened = new StateDatabase(dataDir)
      const recovered = new ApplyService(reopened).recoverPending()
      assert.equal(recovered.length, 1)
      assert.equal(recovered[0].ok, false)
      if (!recovered[0].ok) {
        assert.equal(recovered[0].kind, 'conflict')
        assert.equal(recovered[0].conflictPath, 'b.txt')
      }
      assert.equal(readFileSync(join(wt, 'b.txt'), 'utf8'), 'third-party-content\n')
      reopened.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
