import assert from 'node:assert/strict'
import test from 'node:test'
import { createUnifiedDiff, parseUnifiedDiffHunks } from '../src/proposals/diff.ts'
import { reconstructSelectedFileText } from '../src/proposals/hunk-review.ts'
import type { ReviewFileView } from '../src/proposals/service.ts'
import {
  anchorReviewText,
  createReviewTextIndex,
  hasUniformSelectionStream,
  reviewLineNumber,
} from '../src/client/review-text-anchors.ts'
import type { ReviewFileDto } from '../src/client/api.ts'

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
      op: 'modify',
      beforeExists: true,
      afterExists: true,
      beforeSha: null,
      afterSha: null,
      beforeText: raw,
      afterText: raw,
      diffPatch: '',
      hunks: [],
    } as unknown as ReviewFileDto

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
