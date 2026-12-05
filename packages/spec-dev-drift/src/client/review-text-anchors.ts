import type { ReviewFileDto } from './api.ts'
import { h } from './runtime.ts'

export type ReviewTextSide = 'old' | 'new'

export interface ReviewTextAnchor {
  readonly filePath: string
  readonly lineSide: ReviewTextSide
  readonly lineNumber: number
  readonly endLineNumber: number
  readonly startOffset: number
  readonly endOffset: number
  readonly quote: string
  readonly hunkIndex: number | null
}

export interface ReviewTextMark extends ReviewTextAnchor {
  readonly annotationId: string
  readonly number: number
  readonly colorIndex: number
  readonly processing?: boolean
  readonly discussion?: boolean
}

export interface ReviewTextIndex {
  readonly file: ReviewFileDto
  readonly side: ReviewTextSide
  readonly source: string | null
  readonly lineStarts: readonly number[]
}

export interface ReviewTextCharacter {
  readonly start: number
  readonly end: number
}

const indexes = new WeakMap<ReviewFileDto, Partial<Record<ReviewTextSide, ReviewTextIndex>>>()
const SELECTABLE_TEXT = '.cr-review-selectable[data-cr-review-start]'

export function createReviewTextIndex(file: ReviewFileDto, side: ReviewTextSide): ReviewTextIndex {
  let index = indexes.get(file)
  if (!index) {
    index = {}
    indexes.set(file, index)
  }
  const cached = index[side]
  if (cached) return cached

  const source = (side === 'old' ? file.beforeText : file.afterText)?.replace(/\r\n?/g, '\n') ?? null
  const lineStarts = [0]
  if (source !== null) {
    for (let index = source.indexOf('\n'); index !== -1; index = source.indexOf('\n', index + 1)) {
      lineStarts.push(index + 1)
    }
  }
  const result = { file, side, source, lineStarts }
  index[side] = result
  return result
}

export function reviewLineNumber(index: ReviewTextIndex, offset: number): number {
  let first = 0
  let last = index.lineStarts.length
  while (first + 1 < last) {
    const middle = Math.floor((first + last) / 2)
    if (index.lineStarts[middle] <= offset) first = middle
    else last = middle
  }
  return first + 1
}

export function anchorReviewText(index: ReviewTextIndex, startOffset: number, endOffset: number): ReviewTextAnchor | null {
  if (index.source === null || startOffset < 0 || endOffset > index.source.length || endOffset <= startOffset) return null
  const quote = index.source.slice(startOffset, endOffset)
  if (!quote.trim()) return null

  const lineNumber = reviewLineNumber(index, startOffset)
  const endLineNumber = reviewLineNumber(index, endOffset - 1)
  const firstHunk = index.file.hunks.findIndex((hunk) => {
    const start = index.side === 'old' ? hunk.oldStart : hunk.newStart
    const length = index.side === 'old' ? hunk.oldCount : hunk.newCount
    return length > 0 && start <= endLineNumber && start + length > lineNumber
  })
  return {
    filePath: index.file.path,
    lineSide: index.side,
    lineNumber,
    endLineNumber,
    startOffset,
    endOffset,
    quote,
    hunkIndex: firstHunk < 0 ? null : firstHunk,
  }
}

function readLeafSelection(range: Range, leaf: HTMLElement) {
  if (!range.intersectsNode(leaf)) return null
  const boundary = leaf.ownerDocument.createRange()
  boundary.selectNodeContents(leaf)
  const length = boundary.toString().length
  let from = 0
  let through = length
  if (leaf.contains(range.startContainer)) {
    boundary.setEnd(range.startContainer, range.startOffset)
    from = boundary.toString().length
  }
  if (leaf.contains(range.endContainer)) {
    boundary.setEnd(range.endContainer, range.endOffset)
    through = boundary.toString().length
  }
  if (from === through) return null

  const map = leaf.dataset.crReviewMap?.split(',').map(Number)
  const start = Number(leaf.dataset.crReviewStart)
  return {
    filePath: leaf.dataset.crReviewPath,
    side: leaf.dataset.crReviewSide,
    sourceLine: leaf.dataset.crReviewSourceLine === 'true',
    start: map?.[2 * from] ?? start + from,
    end: map?.[2 * through - 1] ?? start + through,
  }
}

export function hasUniformSelectionStream(
  pieces: readonly { readonly filePath?: string; readonly side?: string }[],
): boolean {
  const first = pieces[0]
  if (!first || (first.side !== 'old' && first.side !== 'new') || !first.filePath) return false
  return pieces.every((piece) => piece.filePath === first.filePath && piece.side === first.side)
}

function collectCandidateLeaves(scope: HTMLElement, range: Range): HTMLElement[] {
  const ancestor = range.commonAncestorContainer
  const ancestorEl = ancestor instanceof HTMLElement ? ancestor : ancestor.parentElement
  if (ancestorEl && scope.contains(ancestorEl)) {
    const singleLeaf = ancestorEl.closest<HTMLElement>(SELECTABLE_TEXT)
    if (singleLeaf && scope.contains(singleLeaf)) return [singleLeaf]
    return Array.from(ancestorEl.querySelectorAll<HTMLElement>(SELECTABLE_TEXT))
  }
  return Array.from(scope.querySelectorAll<HTMLElement>(SELECTABLE_TEXT))
}

export function readReviewTextSelection(scope: HTMLElement, files: readonly ReviewFileDto[]): {
  readonly anchor: ReviewTextAnchor
  readonly rect: DOMRect
} | null {
  const selection = scope.ownerDocument.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null
  const range = selection.getRangeAt(0)
  if (!scope.contains(range.startContainer) || !scope.contains(range.endContainer)) return null

  const pieces = collectCandidateLeaves(scope, range)
    .map((leaf) => readLeafSelection(range, leaf))
    .filter((piece) => piece !== null)
  if (!hasUniformSelectionStream(pieces)) return null
  const first = pieces[0]
  const last = pieces[pieces.length - 1]
  if (!first || !last || (first.side !== 'old' && first.side !== 'new')) return null
  const file = files.find((file) => file.path === first.filePath)
  if (!file) return null

  const index = createReviewTextIndex(file, first.side)
  if (first.sourceLine && index.source !== null) {
    // A source diff omits lines between hunks. Never include hidden text in a selection.
    for (let i = 1; i < pieces.length; i += 1) {
      if (index.source.slice(pieces[i - 1].end, pieces[i].start).trim()) return null
    }
  }
  const anchor = anchorReviewText(index, first.start, last.end)
  if (!anchor) return null
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0)
  const rect = (selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset
    ? rects[0]
    : rects.at(-1)) ?? range.getBoundingClientRect()
  return { anchor, rect }
}

const marksBySideCache = new WeakMap<readonly ReviewTextMark[], WeakMap<ReviewTextIndex, readonly ReviewTextMark[]>>()

export function reviewMarksForSide(index: ReviewTextIndex, marks: readonly ReviewTextMark[]): ReviewTextMark[] {
  if (index.source === null || marks.length === 0) return []
  let byIndex = marksBySideCache.get(marks)
  if (!byIndex) {
    byIndex = new WeakMap()
    marksBySideCache.set(marks, byIndex)
  }
  const cached = byIndex.get(index)
  if (cached) return [...cached]

  const source = index.source
  const matched = marks.filter((mark) => mark.filePath === index.file.path && mark.lineSide === index.side
    && source.slice(mark.startOffset, mark.endOffset) === mark.quote)
  byIndex.set(index, matched)
  return [...matched]
}

interface MarkSpan {
  readonly mark: ReviewTextMark
  readonly first: number
  readonly last: number
}

function markText(
  value: string,
  positions: number | readonly ReviewTextCharacter[],
  marks: readonly ReviewTextMark[],
  badge: (mark: ReviewTextMark, start: number) => boolean,
) {
  const spans: MarkSpan[] = []
  const boundaries = new Set([0, value.length])
  for (const mark of marks) {
    const first = typeof positions === 'number'
      ? Math.max(0, mark.startOffset - positions)
      : positions.findIndex((position) => position.end > mark.startOffset)
    const last = typeof positions === 'number'
      ? Math.min(value.length, mark.endOffset - positions)
      : positions.findIndex((position) => position.start >= mark.endOffset)
    const through = last < 0 && typeof positions !== 'number' ? value.length : last
    if (first < 0 || through <= first || first >= value.length) continue
    spans.push({ mark, first, last: through })
    boundaries.add(first)
    boundaries.add(through)
  }
  if (!spans.length) return value

  const sorted = [...boundaries].sort((a, b) => a - b)
  return sorted.slice(0, -1).map((start, index) => {
    const text = value.slice(start, sorted[index + 1])
    const active = spans.filter((span) => span.first <= start && span.last > start)
    const decorate = (content: unknown, { mark }: MarkSpan) => h('mark', {
      className: `cr-review-mark${mark.processing ? ' is-processing' : ''}`,
      'data-cr-annotation-id': mark.annotationId,
      'data-cr-mark-color': mark.colorIndex,
    }, content)
    const badges = active.filter((span) => span.first === start && badge(span.mark, start)).map(({ mark }) => h('span', {
      key: mark.annotationId,
      className: 'cr-review-mark-number',
      role: 'button',
      tabIndex: 0,
      'aria-label': mark.discussion ? `打开讨论 ${mark.number}` : `打开标记 ${mark.number}`,
      'data-cr-annotation-id': mark.annotationId,
      'data-cr-mark-number': mark.number,
      'data-cr-mark-color': mark.colorIndex,
      onKeyDown: (event: { readonly key: string; readonly currentTarget: HTMLElement; preventDefault(): void }) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.currentTarget.click()
      },
    }))
    return h('span', { key: start }, active.reduce<unknown>(decorate, text), badges)
  })
}

export function renderLocatedReviewText(input: {
  readonly value: string
  readonly index: ReviewTextIndex
  readonly positions: number | readonly ReviewTextCharacter[]
  readonly marks: readonly ReviewTextMark[]
  readonly badge?: (mark: ReviewTextMark, start: number) => boolean
  readonly key?: number
  readonly sourceLine?: boolean
}) {
  const { value, index, positions, marks, key } = input
  if (!value) return value
  const start = typeof positions === 'number' ? positions : positions[0]?.start
  const end = typeof positions === 'number' ? start + value.length : positions.at(-1)?.end
  if (start === undefined || end === undefined) return value
  const mapping = typeof positions === 'number' ? undefined : positions.flatMap(({ start, end }) => [start, end]).join(',')
  return h('span', {
    key,
    className: 'cr-review-selectable',
    'data-cr-review-path': index.file.path,
    'data-cr-review-side': index.side,
    'data-cr-review-start': start,
    'data-cr-review-end': end,
    'data-cr-review-line': reviewLineNumber(index, start),
    'data-cr-review-end-line': reviewLineNumber(index, end - 1),
    'data-cr-review-map': mapping,
    'data-cr-review-source-line': input.sourceLine ? 'true' : undefined,
  }, markText(value, positions, marks, input.badge ?? ((mark) => mark.startOffset >= start)))
}

export function renderReviewSourceText(
  index: ReviewTextIndex,
  lineNumber: number | null,
  text: string,
  marks: readonly ReviewTextMark[],
  alternateIndex?: ReviewTextIndex,
  alternateLineNumber?: number | null,
) {
  if (lineNumber === null || !index.source) return text || ' '
  const start = index.lineStarts[lineNumber - 1]
  const value = text.replace(/\r$/, '')
  if (start === undefined || !value || !index.source.startsWith(value, start)) return text || ' '
  const end = start + value.length

  const lineMarks: ReviewTextMark[] = []
  if (marks.length > 0) {
    for (const mark of reviewMarksForSide(index, marks)) {
      if (mark.endOffset > start && mark.startOffset < end) lineMarks.push(mark)
    }
    const alternateStart = alternateLineNumber ? alternateIndex?.lineStarts[alternateLineNumber - 1] : undefined
    if (alternateIndex && alternateStart !== undefined) {
      const alternateEnd = alternateStart + value.length
      const delta = start - alternateStart
      for (const mark of reviewMarksForSide(alternateIndex, marks)) {
        if (mark.endOffset > alternateStart && mark.startOffset < alternateEnd) {
          lineMarks.push({ ...mark, startOffset: mark.startOffset + delta, endOffset: mark.endOffset + delta })
        }
      }
    }
  }
  return renderLocatedReviewText({ index, value, positions: start, marks: lineMarks, sourceLine: true })
}
