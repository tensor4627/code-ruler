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

interface ReviewTextFile {
  readonly path: string
  readonly beforeText?: string | null
  readonly afterText?: string | null
  readonly hunks: readonly {
    readonly oldStart: number
    readonly oldCount: number
    readonly newStart: number
    readonly newCount: number
  }[]
}

export interface ReviewTextIndex {
  readonly file: ReviewTextFile
  readonly side: ReviewTextSide
  readonly source: string | null
  readonly lineStarts: readonly number[]
}

const indexes = new WeakMap<ReviewTextFile, Partial<Record<ReviewTextSide, ReviewTextIndex>>>()

export function createReviewTextIndex(file: ReviewTextFile, side: ReviewTextSide): ReviewTextIndex {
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
    for (let offset = source.indexOf('\n'); offset !== -1; offset = source.indexOf('\n', offset + 1)) {
      lineStarts.push(offset + 1)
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

export function hasUniformSelectionStream(
  pieces: readonly { readonly filePath?: string; readonly side?: string }[],
): boolean {
  const first = pieces[0]
  if (!first || (first.side !== 'old' && first.side !== 'new') || !first.filePath) return false
  return pieces.every((piece) => piece.filePath === first.filePath && piece.side === first.side)
}

interface OrderedMark {
  readonly mark: ReviewTextMark
  readonly order: number
}

interface MarkRangeNode extends OrderedMark {
  readonly maxEnd: number
  readonly left: MarkRangeNode | undefined
  readonly right: MarkRangeNode | undefined
}

const markRanges = new WeakMap<readonly ReviewTextMark[], MarkRangeNode>()
const noMarks: readonly ReviewTextMark[] = []

function buildMarkRangeTree(sorted: readonly OrderedMark[], first = 0, end = sorted.length): MarkRangeNode {
  const middle = Math.floor((first + end) / 2)
  const entry = sorted[middle]
  const left = first < middle ? buildMarkRangeTree(sorted, first, middle) : undefined
  const right = middle + 1 < end ? buildMarkRangeTree(sorted, middle + 1, end) : undefined
  return { ...entry, left, right, maxEnd: Math.max(entry.mark.endOffset, left?.maxEnd ?? -Infinity, right?.maxEnd ?? -Infinity) }
}

function collectOverlappingMarks(node: MarkRangeNode | undefined, start: number, end: number, result: OrderedMark[]): void {
  if (!node || node.maxEnd <= start) return
  collectOverlappingMarks(node.left, start, end, result)
  // All marks in the right subtree start at or after this mark.
  if (node.mark.startOffset >= end) return
  if (node.mark.endOffset > start) result.push(node)
  collectOverlappingMarks(node.right, start, end, result)
}

export function reviewMarksInRange(marks: readonly ReviewTextMark[], start: number, end: number): readonly ReviewTextMark[] {
  if (marks.length === 0 || start >= end) return noMarks
  if (marks.length <= 8) {
    return marks.filter((mark) => mark.endOffset > start && mark.startOffset < end)
  }

  let root = markRanges.get(marks)
  if (!root) {
    const sorted = marks.map((mark, order) => ({ mark, order })).sort((a, b) => a.mark.startOffset - b.mark.startOffset)
    root = buildMarkRangeTree(sorted)
    markRanges.set(marks, root)
  }
  const matches: OrderedMark[] = []
  collectOverlappingMarks(root, start, end, matches)
  if (matches.length === 0) return noMarks
  // Nest marks and render badges in their original annotation order.
  return matches.sort((a, b) => a.order - b.order).map(({ mark }) => mark)
}
