import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { CaseService } from '../packages/spec-dev-drift/dist/cases/service.js'
import { createUnifiedDiff } from '../packages/spec-dev-drift/dist/proposals/diff.js'
import { ProposalService } from '../packages/spec-dev-drift/dist/proposals/service.js'
import { captureWorktreeSnapshot, validateUtf8TextBytes } from '../packages/spec-dev-drift/dist/proposals/snapshot.js'
import { renderReviewHtml } from '../packages/spec-dev-drift/dist/review/html-renderer.js'
import { StateDatabase } from '../packages/spec-dev-drift/dist/storage/db.js'

function createLcg(initialSeed) {
  let state = initialSeed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state
  }
}

function generateLines(lineCount, rng, mutateRate = 0, baseLines = null) {
  const lines = []
  for (let i = 0; i < lineCount; i += 1) {
    if (baseLines && rng() % 1000 >= Math.round(mutateRate * 1000)) {
      lines.push(baseLines[i])
    } else {
      lines.push(`line-${i}-${(rng() >>> 8).toString(36)}-payload-spec-dev-drift-benchmark`)
    }
  }
  return lines
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function round(n, digits = 3) {
  const factor = 10 ** digits
  return Math.round(n * factor) / factor
}

function measureCase(name, iterations, warmup, fn) {
  for (let i = 0; i < warmup; i += 1) {
    fn()
  }
  if (typeof globalThis.gc === 'function') globalThis.gc()

  const timesMs = []
  let maxHeapDeltaBytes = 0
  let maxRssDeltaBytes = 0
  const baseMem = process.memoryUsage()

  for (let i = 0; i < iterations; i += 1) {
    if (typeof globalThis.gc === 'function') globalThis.gc()
    const memBefore = process.memoryUsage()
    const t0 = performance.now()
    fn()
    const t1 = performance.now()
    const memAfter = process.memoryUsage()

    timesMs.push(t1 - t0)
    const heapDelta = Math.max(0, memAfter.heapUsed - memBefore.heapUsed + (memAfter.arrayBuffers - memBefore.arrayBuffers))
    const rssDelta = Math.max(0, memAfter.rss - baseMem.rss)
    if (heapDelta > maxHeapDeltaBytes) maxHeapDeltaBytes = heapDelta
    if (rssDelta > maxRssDeltaBytes) maxRssDeltaBytes = rssDelta
  }

  const totalMs = timesMs.reduce((a, b) => a + b, 0)
  return {
    name,
    iterations,
    medianMs: round(median(timesMs)),
    meanMs: round(totalMs / iterations),
    minMs: round(Math.min(...timesMs)),
    maxMs: round(Math.max(...timesMs)),
    peakHeapDeltaMb: round(maxHeapDeltaBytes / (1024 * 1024)),
    peakRssDeltaMb: round(maxRssDeltaBytes / (1024 * 1024)),
  }
}

const results = []

// 1. diff_medium_2000: 2,000 lines with 5% scattered edits
{
  const rng = createLcg(0x1001)
  const aLines = generateLines(2000, rng)
  const bLines = generateLines(2000, rng, 0.05, aLines)
  const aText = `${aLines.join('\n')}\n`
  const bText = `${bLines.join('\n')}\n`
  results.push(
    measureCase('diff_medium_2000', 11, 2, () => {
      const res = createUnifiedDiff('src/medium.ts', aText, bText)
      if (res.hunks.length === 0) throw new Error('expected hunks')
    }),
  )
}

// 2. diff_divergent_2500: 2,500 lines with 60% divergent edits
{
  const rng = createLcg(0x2002)
  const aLines = generateLines(2500, rng)
  const bLines = generateLines(2500, rng, 0.6, aLines)
  const aText = `${aLines.join('\n')}\n`
  const bText = `${bLines.join('\n')}\n`
  results.push(
    measureCase('diff_divergent_2500', 5, 1, () => {
      const res = createUnifiedDiff('src/divergent.ts', aText, bText)
      if (res.hunks.length === 0) throw new Error('expected hunks')
    }),
  )
}

// 3. diff_large_single_edit_10000: 10,000 lines with 2 localized edits
{
  const rng = createLcg(0x3003)
  const aLines = generateLines(10000, rng)
  const bLines = [...aLines]
  bLines[2500] = `${bLines[2500]}-edited-1`
  bLines[7500] = `${bLines[7500]}-edited-2`
  const aText = `${aLines.join('\n')}\n`
  const bText = `${bLines.join('\n')}\n`
  results.push(
    measureCase('diff_large_single_edit_10000', 11, 2, () => {
      const res = createUnifiedDiff('src/large.ts', aText, bText)
      if (res.hunks.length !== 2) throw new Error(`expected 2 hunks, got ${res.hunks.length}`)
    }),
  )
}

// 4. get_review_10x1000: 50 repeated ProposalService.getReview() reads on a 10-file x 1,000-line proposal
{
  const root = mkdtempSync(join(tmpdir(), 'sdd-bench-review-'))
  const wt = join(root, 'wt')
  const dataDir = join(root, 'data')
  mkdirSync(wt, { recursive: true })
  const db = new StateDatabase(dataDir)
  try {
    const rng = createLcg(0x4004)
    const proposals = new ProposalService(db)
    const changes = []
    for (let f = 0; f < 10; f += 1) {
      const aLines = generateLines(1000, rng)
      const bLines = generateLines(1000, rng, 0.08, aLines)
      const rel = `docs/file-${f}.md`
      mkdirSync(dirname(join(wt, rel)), { recursive: true })
      writeFileSync(join(wt, rel), `${aLines.join('\n')}\n`, 'utf8')
      changes.push({ path: rel, afterText: `${bLines.join('\n')}\n` })
    }
    const created = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'BENCH-REV',
      title: '10x1000 review bench',
      rationale: 'Benchmark getReview performance',
      evidenceVersion: 'bench-v1',
      changes,
    })
    if (!created.ok) throw new Error(created.message)

    results.push(
      measureCase('get_review_10x1000', 5, 1, () => {
        for (let r = 0; r < 50; r += 1) {
          const view = proposals.getReview({
            projectRoot: wt,
            worktreeRoot: wt,
            proposalId: 'BENCH-REV',
            revision: 1,
          })
          if (!view || view.files.length !== 10) throw new Error('invalid view')
        }
      }),
    )
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

// 5. snapshot_4mb_utf8_and_bin: validateUtf8TextBytes + captureWorktreeSnapshot on 4 MB UTF-8 & 4 MB NUL-near-end
{
  const root = mkdtempSync(join(tmpdir(), 'sdd-bench-snap-'))
  const wt = join(root, 'wt')
  mkdirSync(wt, { recursive: true })
  try {
    const chunk = 'Hello 世界 spec-dev-drift UTF-8 benchmark payload line!\n'
    const chunkBuf = Buffer.from(chunk, 'utf8')
    const count = Math.ceil((4 * 1024 * 1024) / chunkBuf.length)
    const utf8Buf = Buffer.concat(Array.from({ length: count }, () => chunkBuf)).subarray(0, 4 * 1024 * 1024)
    const binBuf = Buffer.from(utf8Buf)
    binBuf[binBuf.length - 17] = 0

    writeFileSync(join(wt, 'large-utf8.txt'), utf8Buf)
    writeFileSync(join(wt, 'large-bin.dat'), binBuf)

    results.push(
      measureCase('snapshot_4mb_utf8_and_bin', 9, 2, () => {
        const v1 = validateUtf8TextBytes(utf8Buf)
        const v2 = validateUtf8TextBytes(binBuf)
        if (!v1.ok || v2.ok) throw new Error('unexpected validation result')
        const s1 = captureWorktreeSnapshot(wt, 'large-utf8.txt')
        const s2 = captureWorktreeSnapshot(wt, 'large-bin.dat')
        if (s1.status !== 'ok' || s2.status !== 'unsupported') throw new Error('unexpected snapshot result')
      }),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// 6. sqlite_queries_500: 500 proposals/revisions + 500 cases + 200 precedents
{
  const root = mkdtempSync(join(tmpdir(), 'sdd-bench-sql-'))
  const wt = join(root, 'wt')
  const dataDir = join(root, 'data')
  mkdirSync(wt, { recursive: true })
  writeFileSync(join(wt, 'spec.md'), 'baseline\n', 'utf8')

  const db = new StateDatabase(dataDir)
  try {
    const proposals = new ProposalService(db)
    const cases = new CaseService(db)
    const shortCodes = []

    for (let i = 0; i < 500; i += 1) {
      const res = proposals.createProposal({
        projectRoot: wt,
        worktreeRoot: wt,
        proposalId: `SP-${String(i).padStart(4, '0')}`,
        title: `Proposal ${i}`,
        rationale: `Rationale ${i}`,
        evidenceVersion: `ev-${i}`,
        changes: [{ path: 'spec.md', afterText: `updated-${i}\n` }],
      })
      if (!res.ok) throw new Error(res.message)
      if (i % 5 === 0) shortCodes.push(res.review.shortCode)
    }

    for (let i = 0; i < 500; i += 1) {
      cases.recordCase({
        projectRoot: wt,
        worktreeRoot: wt,
        caseId: `CASE-${String(i).padStart(4, '0')}`,
        source: { sourceEvent: `EVT-${i}`, changeId: `CHG-${i}`, sourceType: 'synthetic' },
        intent: `Intent ${i}`,
        diffRef: `diff-${i}.patch`,
        anchors: { clause: `C-${i % 10}` },
        scope: { reportId: `R-${i % 20}` },
      })
    }

    for (let i = 0; i < 200; i += 1) {
      cases.registerPrecedent({
        projectRoot: wt,
        precedentId: `PREC-${String(i).padStart(4, '0')}`,
        caseIds: [`CASE-${String(i).padStart(4, '0')}`],
        rulingText: `Ruling ${i}`,
        decisionSource: { actor: 'maintainer' },
        targetObject: `R-${i % 20}`,
        allowedOperation: `OP-${i % 10}`,
        validFrom: '2025-01-01T00:00:00Z',
        validUntil: '2035-01-01T00:00:00Z',
        maxUses: 5,
      })
    }

    results.push(
      measureCase('sqlite_queries_500', 5, 1, () => {
        for (let i = 0; i < 200; i += 1) {
          proposals.resolveShortCode({ projectRoot: wt, worktreeRoot: wt, prefix: shortCodes[i % shortCodes.length] })
        }
        for (let i = 0; i < 50; i += 1) {
          const list = proposals.listProposals({ projectRoot: wt, worktreeRoot: wt })
          if (list.length !== 500) throw new Error(`expected 500 proposals, got ${list.length}`)
        }
        for (let i = 0; i < 200; i += 1) {
          cases.findCases({ projectRoot: wt, status: i % 2 === 0 ? 'OBSERVING' : 'EXEMPT' })
        }
        for (let i = 0; i < 200; i += 1) {
          cases.findPrecedents({
            projectRoot: wt,
            targetObject: `R-${i % 20}`,
            operation: `OP-${i % 10}`,
            at: '2030-06-01T00:00:00Z',
          })
        }
      }),
    )
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

// 7. render_html_20x200: renderReviewHtml on a 20-file x 200-line-diff ReviewView (20x)
{
  const root = mkdtempSync(join(tmpdir(), 'sdd-bench-html-'))
  const wt = join(root, 'wt')
  const dataDir = join(root, 'data')
  mkdirSync(wt, { recursive: true })
  const db = new StateDatabase(dataDir)
  try {
    const rng = createLcg(0x7007)
    const proposals = new ProposalService(db)
    const changes = []
    for (let f = 0; f < 20; f += 1) {
      const aLines = generateLines(200, rng)
      const bLines = generateLines(200, rng, 0.25, aLines)
      const rel = `pages/doc-${f}.md`
      mkdirSync(dirname(join(wt, rel)), { recursive: true })
      writeFileSync(join(wt, rel), `${aLines.join('\n')}\n`, 'utf8')
      changes.push({ path: rel, afterText: `${bLines.join('\n')}\n` })
    }
    const created = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'BENCH-HTML',
      title: '20x200 HTML render bench',
      rationale: 'Benchmark renderReviewHtml performance',
      evidenceVersion: 'bench-html-v1',
      changes,
    })
    if (!created.ok) throw new Error(created.message)
    const view = created.review

    results.push(
      measureCase('render_html_20x200', 7, 1, () => {
        for (let i = 0; i < 20; i += 1) {
          const html = renderReviewHtml(view)
          if (html.length < 1000) throw new Error('unexpected small html')
        }
      }),
    )
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  results,
}

const outIdx = process.argv.indexOf('--out')
if (outIdx !== -1 && process.argv[outIdx + 1]) {
  const outPath = resolve(process.argv[outIdx + 1])
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  console.log(`Wrote benchmark report to ${outPath}`)
}

for (const r of results) {
  console.log(
    `${r.name.padEnd(30)} median=${String(r.medianMs).padStart(8)}ms  mean=${String(r.meanMs).padStart(8)}ms  heapDelta=${String(r.peakHeapDeltaMb).padStart(7)}MB  rssDelta=${String(r.peakRssDeltaMb).padStart(7)}MB`,
  )
}
