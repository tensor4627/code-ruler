import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SQLInputValue } from 'node:sqlite'
import test from 'node:test'
import { countUnifiedDiffHunks, createUnifiedDiff, parseUnifiedDiffHunks } from '../src/proposals/diff.ts'
import { HunkReviewService, reconstructSelectedFileText } from '../src/proposals/hunk-review.ts'
import { ProposalService, type ReviewFileView } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'
import { parseMarkdownOutline } from '../src/archives/service.ts'
import {
  anchorReviewText,
  createReviewTextIndex,
  hasUniformSelectionStream,
  reviewLineNumber,
} from '../src/client/review-text-index.ts'

/** Deterministic xorshift32 PRNG for reproducible property-based tests. */
function makeRng(seed: number) {
  let state = seed >>> 0
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 0x100000000
  }
}

const LINE_POOL = [
  'alpha',
  'beta',
  'gamma',
  'delta',
  '  indented line',
  '@@ -1,2 +1,2 @@ literal header text',
  '\\ No newline at end of file',
  '中文条款：必须经过审批',
  '',
  'const x = a & b < c > d',
]

function randomDoc(rng: () => number, maxLines = 18): string {
  const count = Math.floor(rng() * maxLines)
  if (count === 0) return ''
  const eol = rng() < 0.25 ? '\r\n' : '\n'
  const lines: string[] = []
  for (let i = 0; i < count; i += 1) {
    lines.push(LINE_POOL[Math.floor(rng() * LINE_POOL.length)])
  }
  const trailing = rng() < 0.7 ? eol : ''
  return lines.join(eol) + trailing
}

function toReviewFileView(path: string, beforeText: string, afterText: string, ctx = 3): ReviewFileView {
  const diff = createUnifiedDiff(path, beforeText, afterText, ctx)
  return {
    path,
    op: 'modify',
    beforeExists: true,
    afterExists: true,
    beforeSha: null,
    afterSha: null,
    beforeText,
    afterText,
    diffPatch: diff.patch,
    hunks: diff.hunks,
  }
}

test('property: unified diff round-trip (parseUnifiedDiffHunks === createUnifiedDiff.hunks) and full/empty hunk reconstruction', () => {
  const rng = makeRng(0x5eed1234)
  for (let trial = 0; trial < 200; trial += 1) {
    const before = randomDoc(rng, 22)
    const after = randomDoc(rng, 22)
    const ctx = trial % 4
    const diff = createUnifiedDiff('specs/prop.md', before, after, ctx)
    const parsed = parseUnifiedDiffHunks(diff.patch)

    assert.deepEqual(parsed, diff.hunks, `Trial ${trial}: parsed hunks diverged from generated hunks`)

    const file = toReviewFileView('specs/prop.md', before, after, ctx)
    const allSelected = new Set(file.hunks.map((_, idx) => idx))
    const reconAll = reconstructSelectedFileText(file, allSelected)
    assert.equal(reconAll.ok, true, `Trial ${trial}: full reconstruction failed`)
    if (reconAll.ok) {
      assert.equal(reconAll.afterText, after, `Trial ${trial}: full reconstruction != afterText`)
    }

    const reconNone = reconstructSelectedFileText(file, new Set())
    assert.equal(reconNone.ok, true, `Trial ${trial}: empty reconstruction failed`)
    if (reconNone.ok) {
      assert.equal(reconNone.afterText, before, `Trial ${trial}: empty reconstruction != beforeText`)
      assert.equal(reconNone.changed, false)
    }
  }
})

test('property: partial hunk subset reconstruction composes cleanly to final afterText', () => {
  const rng = makeRng(0xc0ffee99)
  for (let trial = 0; trial < 150; trial += 1) {
    const before = randomDoc(rng, 26)
    const after = randomDoc(rng, 26)
    const file = toReviewFileView('specs/partial.md', before, after, 2)
    if (file.hunks.length < 2) continue

    const subset = new Set<number>()
    for (let i = 0; i < file.hunks.length; i += 1) {
      if (rng() < 0.5) subset.add(i)
    }
    const partial = reconstructSelectedFileText(file, subset)
    assert.equal(partial.ok, true, `Trial ${trial}: partial reconstruction failed`)
    if (!partial.ok || partial.afterText === null) continue

    // Applying the remaining diff from partial.afterText -> after must converge to exact afterText.
    const remainderFile = toReviewFileView('specs/partial.md', partial.afterText, after, 2)
    const allRemaining = new Set(remainderFile.hunks.map((_, idx) => idx))
    const finalRecon = reconstructSelectedFileText(remainderFile, allRemaining)
    assert.equal(finalRecon.ok, true, `Trial ${trial}: remainder reconstruction failed`)
    if (finalRecon.ok) {
      assert.equal(finalRecon.afterText, after, `Trial ${trial}: two-step partial apply did not converge`)
    }
  }
})

test('property: review text index line numbers are monotonic and anchorReviewText preserves exact quote slices across LF/CRLF', () => {
  const rng = makeRng(0xbeef42)
  for (let trial = 0; trial < 150; trial += 1) {
    const raw = randomDoc(rng, 20)
    const dto = {
      path: 'specs/anchor.md',
      beforeText: raw,
      afterText: raw,
      hunks: [],
    }

    const index = createReviewTextIndex(dto, 'new')
    assert.ok(index.source !== null)
    assert.equal(index.source.includes('\r'), false, `Trial ${trial}: CR must be normalized`)

    // Monotonicity of reviewLineNumber
    let prevLine = 1
    for (let pos = 0; pos < index.source.length; pos += 1) {
      const line = reviewLineNumber(index, pos)
      assert.ok(line >= prevLine && line <= index.lineStarts.length)
      prevLine = line
    }

    if (index.source.length >= 2) {
      const a = Math.floor(rng() * index.source.length)
      const b = Math.min(index.source.length, a + 1 + Math.floor(rng() * (index.source.length - a)))
      const slice = index.source.slice(a, b)
      const anchor = anchorReviewText(index, a, b)
      if (!slice.trim()) {
        assert.equal(anchor, null)
      } else {
        assert.ok(anchor !== null)
        assert.equal(anchor.quote, slice)
        assert.ok(anchor.lineNumber >= 1 && anchor.lineNumber <= anchor.endLineNumber)
      }
    }
  }
})

test('property (regression): split-diff selection stream rejects any mixed-side or mixed-file sweep even when endpoints match', () => {
  const rng = makeRng(0x13579bdf)
  for (let trial = 0; trial < 200; trial += 1) {
    const len = 1 + Math.floor(rng() * 8)
    const pieces = Array.from({ length: len }, () => ({
      filePath: rng() < 0.85 ? 'specs/a.md' : 'specs/b.md',
      side: rng() < 0.5 ? 'new' : 'old',
    }))
    const allSame = pieces.every((p) => p.filePath === pieces[0].filePath && p.side === pieces[0].side)
    assert.equal(hasUniformSelectionStream(pieces), allSame)
  }

  // Explicit counterexample: starts on new, sweeps through old, ends on new
  assert.equal(
    hasUniformSelectionStream([
      { filePath: 'specs/a.md', side: 'new' },
      { filePath: 'specs/a.md', side: 'old' },
      { filePath: 'specs/a.md', side: 'new' },
    ]),
    false,
  )
})

test('property: the fast hunk counter matches parsed hunk counts', () => {
  const rng = makeRng(0x9e3779b9)
  for (let trial = 0; trial < 200; trial += 1) {
    const before = randomDoc(rng, 24)
    const after = randomDoc(rng, 24)
    const diff = createUnifiedDiff('specs/count.md', before, after, trial % 4)
    assert.equal(
      countUnifiedDiffHunks(diff.patch),
      parseUnifiedDiffHunks(diff.patch).length,
      `Trial ${trial}: fast hunk counter diverged from full parser`,
    )
  }
  // Only LF starts a patch line, even when a content line contains other Unicode line separators.
  const mixedSeparators = '@@ -1 +1 @@\r\n-old\n+new\u2028@@ -2 +2 @@\n@@ -5 +5 @@'
  assert.equal(countUnifiedDiffHunks(mixedSeparators), parseUnifiedDiffHunks(mixedSeparators).length)
})

test('workspace summaries keep file and annotation counts on the revision read before a concurrent edit', (t) => {
  const worktreeRoot = mkdtempSync(join(tmpdir(), 'sdd-summary-race-'))
  const binding = { projectRoot: worktreeRoot, worktreeRoot }
  const dataDir = join(worktreeRoot, 'data')
  const reader = new StateDatabase(dataDir)
  const writer = new StateDatabase(dataDir)
  t.after(() => {
    reader.close()
    writer.close()
    rmSync(worktreeRoot, { recursive: true, force: true })
  })

  writeFileSync(join(worktreeRoot, 'SPEC.md'), 'Original\n')
  const proposalService = new ProposalService(writer)
  const reviewService = new HunkReviewService(reader)
  const proposalId = 'SP-SUMMARY'
  const proposal = { ...binding, proposalId, title: 'Concurrent edit', rationale: 'Fixture' }
  const v1 = proposalService.createProposal({
    ...proposal,
    evidenceVersion: '1',
    changes: [{ path: 'SPEC.md', afterText: 'Version 1\n' }],
  })
  assert.ok(v1.ok)
  reviewService.addAnnotation(binding, { proposalId, revision: 1, filePath: 'SPEC.md', comment: 'On the first revision' })

  const prepare = reader.stmt.bind(reader)
  let revised = false
  t.mock.method(reader, 'stmt', (sql: string) => {
    const statement = prepare(sql)
    if (!sql.includes('FROM proposals p') || !sql.includes('r.revision = p.current_revision')) return statement
    return new Proxy(statement, {
      get(target, prop, receiver) {
        if (prop !== 'all') return Reflect.get(target, prop, receiver)
        return (...args: SQLInputValue[]) => {
          const rows = statement.all(...args)
          if (!revised) {
            revised = true
            const v2 = proposalService.reviseProposal({
              ...proposal,
              evidenceVersion: '2',
              changes: [
                { path: 'SPEC.md', afterText: 'Version 2\n' },
                { path: 'extra.md', afterText: 'New second file\n' },
              ],
            })
            assert.ok(v2.ok)
          }
          return rows
        }
      },
    })
  })

  const [snapshot] = reviewService.listWorkspaceProposals(binding)
  assert.equal(revised, true)
  assert.equal(snapshot.currentRevision, 1)
  assert.equal(snapshot.fileCount, 1)
  assert.equal(snapshot.hunkCount, 1)
  assert.equal(snapshot.openAnnotationCount, 1)
  const [next] = reviewService.listWorkspaceProposals(binding)
  assert.equal(next.currentRevision, 2)
  assert.equal(next.fileCount, 2)
  assert.equal(next.hunkCount, 2)
  assert.equal(next.openAnnotationCount, 0)
})

test('property (regression): parseMarkdownOutline ignores headings inside nested/mismatched CommonMark code fences', () => {
  const rng = makeRng(0x7f4a7c15)
  for (let trial = 0; trial < 150; trial += 1) {
    const lines: string[] = []
    const expected: Array<{ heading: string; level: number; line: number }> = []
    const sections = 2 + Math.floor(rng() * 5)
    for (let s = 0; s < sections; s += 1) {
      const level = 1 + Math.floor(rng() * 4)
      const heading = `Section ${trial}-${s}`
      lines.push(`${'#'.repeat(level)} ${heading}`)
      expected.push({ heading, level, line: lines.length })

      if (rng() < 0.7) {
        const useTilde = rng() < 0.5
        const openLen = 3 + Math.floor(rng() * 2)
        const ch = useTilde ? '~' : '`'
        const other = useTilde ? '`' : '~'
        lines.push(`${ch.repeat(openLen)}md`)
        lines.push(`${other.repeat(3)}`)
        if (openLen === 4) lines.push(`${ch.repeat(3)}`)
        lines.push('# Fake Heading Inside Fence')
        lines.push(`## Another Fake Heading ${s}`)
        lines.push(`${ch.repeat(openLen)}`)
      }
    }
    const eol = trial % 3 === 0 ? '\r\n' : '\n'
    const outline = parseMarkdownOutline(lines.join(eol))
    assert.deepEqual(
      outline.map((o) => ({ heading: o.heading, level: o.level, line: o.line })),
      expected,
      `Trial ${trial}: outline leaked fenced headings or miscomputed line numbers`,
    )
  }
})
