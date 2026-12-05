import { createUnifiedDiff } from './diff.ts'

export interface ReviewTextRange {
  readonly startOffset: number
  readonly endOffset: number
}

interface RangeChange extends ReviewTextRange {
  readonly nextStart: number
  readonly nextEnd: number
}

export function normalizeReviewText(text: string): string {
  return text.replaceAll('\r\n', '\n')
}

export function isWellFormedReviewText(text: string): boolean {
  return !/[\uD800-\uDFFF]/u.test(text)
}

export function reviewTextLine(text: string, offset: number): number {
  let line = 1
  for (let cursor = text.indexOf('\n'); cursor >= 0 && cursor < offset; cursor = text.indexOf('\n', cursor + 1)) {
    line += 1
  }
  return line
}

function lineStarts(text: string): number[] {
  const starts = [0]
  for (let cursor = text.indexOf('\n'); cursor >= 0; cursor = text.indexOf('\n', cursor + 1)) {
    starts.push(cursor + 1)
  }
  return starts
}

function narrowChange(before: string, after: string, change: RangeChange): RangeChange {
  let { startOffset, endOffset, nextStart, nextEnd } = change
  while (startOffset < endOffset && nextStart < nextEnd && before[startOffset] === after[nextStart]) {
    startOffset += 1
    nextStart += 1
  }
  while (startOffset < endOffset && nextStart < nextEnd && before[endOffset - 1] === after[nextEnd - 1]) {
    endOffset -= 1
    nextEnd -= 1
  }
  return { startOffset, endOffset, nextStart, nextEnd }
}

function mapBoundary(offset: number, changes: readonly RangeChange[], isEnd: boolean): number {
  let delta = 0
  for (const change of changes) {
    if (offset < change.startOffset || (isEnd && offset === change.startOffset)) return offset + delta
    if (offset < change.endOffset) return isEnd ? change.nextEnd : change.nextStart
    delta = change.nextEnd - change.endOffset
  }
  return offset + delta
}

export function mapReviewTextRange(
  before: string,
  after: string,
  range: ReviewTextRange,
  edit?: ReviewTextRange & { readonly text: string },
): ReviewTextRange {
  if (before === after) return range
  let changes: RangeChange[]
  if (edit) {
    changes = [{
      startOffset: edit.startOffset,
      endOffset: edit.endOffset,
      nextStart: edit.startOffset,
      nextEnd: edit.startOffset + edit.text.length,
    }]
  } else {
    const oldLines = lineStarts(before)
    const nextLines = lineStarts(after)
    changes = createUnifiedDiff('review', before, after, 0).hunks.flatMap((hunk) => {
      const oldIndex = hunk.oldCount ? hunk.oldStart - 1 : hunk.oldStart
      const newIndex = hunk.newCount ? hunk.newStart - 1 : hunk.newStart
      const pairedLines = hunk.oldCount === hunk.newCount
      const groups = pairedLines ? hunk.oldCount : 1
      return Array.from({ length: groups }, (_, index) =>
        narrowChange(before, after, {
          startOffset: oldLines[oldIndex + index] ?? before.length,
          endOffset: oldLines[oldIndex + index + (pairedLines ? 1 : hunk.oldCount)] ?? before.length,
          nextStart: nextLines[newIndex + index] ?? after.length,
          nextEnd: nextLines[newIndex + index + (pairedLines ? 1 : hunk.newCount)] ?? after.length,
        }),
      )
    })
  }
  const startOffset = mapBoundary(range.startOffset, changes, false)
  const endOffset = Math.max(startOffset, mapBoundary(range.endOffset, changes, true))
  return { startOffset, endOffset }
}

/** Preserve all original text outside the selected range, including line endings. */
export function replaceReviewText(source: string, range: ReviewTextRange, replacement: string): string {
  let skipped = 0
  let start = range.startOffset
  let end = range.endOffset
  for (const newline of source.matchAll(/\r\n/g)) {
    const normalized = newline.index - skipped
    if (normalized >= range.endOffset) break
    if (normalized < range.startOffset) start += 1
    end += 1
    skipped += 1
  }
  const affected = source.slice(start, end)
  const lineEndings = affected.includes('\n') ? affected : source
  const crlf = lineEndings.match(/\r\n/g)?.length ?? 0
  const lf = lineEndings.match(/\n/g)?.length ?? 0
  const inserted = crlf > 0 && crlf * 2 >= lf ? replacement.replaceAll('\n', '\r\n') : replacement
  return source.slice(0, start) + inserted + source.slice(end)
}
