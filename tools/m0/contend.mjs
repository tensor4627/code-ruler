import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ProposalService } from '../../packages/spec-dev-drift/dist/proposals/service.js'
import { StateDatabase } from '../../packages/spec-dev-drift/dist/storage/db.js'

const arg = process.argv[2]
if (!arg) {
  console.error('Usage: node tools/m0/contend.mjs <dataDir-or-state.sqlite>')
  process.exit(2)
}

const resolvedArg = resolve(arg)
const dataDir = resolvedArg.endsWith('.sqlite') ? dirname(resolvedArg) : resolvedArg
const repoDir = join(dataDir, 'm0-lab', 'repo-contend')
mkdirSync(repoDir, { recursive: true })
writeFileSync(join(repoDir, 'spec.md'), '# Contention Spec\nBaseline\n', 'utf8')

const db = new StateDatabase(dataDir)
const proposals = new ProposalService(db)
const proposalId = `M0-CONTEND-${randomUUID().slice(0, 6)}`
const created = proposals.createProposal({
  projectRoot: repoDir,
  worktreeRoot: repoDir,
  proposalId,
  title: 'Cross-process decision contention',
  rationale: 'Verify single-winner mutual exclusion while host holds WAL DB.',
  evidenceVersion: 'm0-contend-v1',
  changes: [{ path: 'spec.md', afterText: '# Contention Spec\nUpdated\n' }],
})
if (!created.ok) {
  throw new Error(created.message)
}
const { revision, reviewDigest } = created.review
db.close()

const workerPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../packages/spec-dev-drift/tests/helpers/concurrent-decide.ts')

function runWorker(decision) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      [
        workerPath,
        dataDir,
        repoDir,
        repoDir,
        proposalId,
        String(revision),
        reviewDigest,
        decision,
        `op-contend-${decision}-${randomUUID().slice(0, 8)}`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('exit', (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`Worker (${decision}) exited ${code}: ${stderr}`))
        return
      }
      resolvePromise(JSON.parse(stdout.trim()))
    })
  })
}

const [resA, resB] = await Promise.all([runWorker('approve'), runWorker('reject')])
const winners = [resA, resB].filter((r) => r.ok === true)
const losers = [resA, resB].filter((r) => r.ok === false)

const summary = {
  proposalId,
  revision,
  results: [resA, resB],
  winnerCount: winners.length,
  loserKinds: losers.map((l) => l.kind),
}
console.log(JSON.stringify(summary))
if (winners.length !== 1 || losers.length !== 1 || losers[0].kind !== 'already_decided') {
  process.exitCode = 1
}
