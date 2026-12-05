import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewMarksInRange, type ReviewTextMark } from '../src/client/review-text-index.ts'

function mark(number: number, startOffset: number, endOffset: number): ReviewTextMark {
  return {
    annotationId: String(number),
    number,
    colorIndex: number % 8,
    filePath: 'SPEC.md',
    lineSide: 'new',
    lineNumber: 1,
    endLineNumber: 1,
    startOffset,
    endOffset,
    quote: '',
    hunkIndex: null,
  }
}

test('review range lookup preserves numbered overlap order and excludes touching endpoints', () => {
  const late = mark(1, 40, 90)
  const early = mark(2, 5, 55)
  const atStart = mark(3, 0, 40)
  const atEnd = mark(4, 60, 100)
  const remote = Array.from({ length: 12 }, (_, index) => mark(5 + index, 120 + index, 130 + index))
  for (const marks of [[late, early, atStart, atEnd], [late, early, atStart, atEnd, ...remote]]) {
    assert.deepEqual(reviewMarksInRange(marks, 40, 60), [late, early])
    assert.deepEqual(reviewMarksInRange(marks, 60, 60), [])
  }
})

test('indexed review ranges match a linear scan for long spans and out-of-order queries', () => {
  const marks = Object.freeze([
    ...Array.from({ length: 128 }, (_, index) => {
      const start = (index * 71) % 490
      return mark(index + 1, start, start + 1 + (index % 9))
    }),
    mark(129, 0, 505),
    mark(130, 34, 412),
  ])
  for (let index = 0; index < 200; index += 1) {
    const start = (index * 83) % 525
    const end = start + 1 + index % 29
    assert.deepEqual(
      reviewMarksInRange(marks, start, end),
      marks.filter((entry) => entry.startOffset < end && entry.endOffset > start),
    )
  }
})
