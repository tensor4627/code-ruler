export interface DiffLineMapping {
  readonly kind: 'context' | 'del' | 'add'
  readonly oldLine: number | null
  readonly newLine: number | null
  readonly content: string
  readonly hasNewline: boolean
}

export interface DiffHunk {
  readonly oldStart: number
  readonly oldCount: number
  readonly newStart: number
  readonly newCount: number
  readonly lines: readonly DiffLineMapping[]
}

export interface UnifiedDiffResult {
  readonly path: string
  readonly headerFrom: string
  readonly headerTo: string
  readonly hunks: readonly DiffHunk[]
  readonly patch: string
}

interface LineToken {
  readonly raw: string // exact slice including optional trailing '\n'
  readonly body: string // slice without trailing '\n' (preserves trailing '\r' if CRLF)
  readonly hasNewline: boolean
}

function splitLinesExact(text: string): LineToken[] {
  if (text.length === 0) return []
  const tokens: LineToken[] = []
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      const raw = text.slice(start, i + 1)
      const body = text.slice(start, i)
      tokens.push({ raw, body, hasNewline: true })
      start = i + 1
    }
  }
  if (start < text.length) {
    const raw = text.slice(start)
    tokens.push({ raw, body: raw, hasNewline: false })
  }
  return tokens
}

interface EditOp {
  readonly kind: 'eq' | 'del' | 'add'
  readonly oldIndex: number | null
  readonly newIndex: number | null
}

/**
 * Linear-space Myers diff producing exact edit operations over LineToken arrays.
 */
function myersDiffTokens(a: readonly LineToken[], b: readonly LineToken[]): EditOp[] {
  const ops: EditOp[] = []

  // Trim common prefix and suffix first for speed.
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix].raw === b[prefix].raw) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix].raw === b[b.length - 1 - suffix].raw
  ) {
    suffix += 1
  }

  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: 'eq', oldIndex: i, newIndex: i })
  }

  const midAStart = prefix
  const midAEnd = a.length - suffix
  const midBStart = prefix
  const midBEnd = b.length - suffix

  if (midAStart < midAEnd || midBStart < midBEnd) {
    diffRange(a, midAStart, midAEnd, b, midBStart, midBEnd, ops)
  }

  for (let i = 0; i < suffix; i += 1) {
    const ai = midAEnd + i
    const bi = midBEnd + i
    ops.push({ kind: 'eq', oldIndex: ai, newIndex: bi })
  }

  return ops
}

function diffRange(
  a: readonly LineToken[],
  aStart: number,
  aEnd: number,
  b: readonly LineToken[],
  bStart: number,
  bEnd: number,
  out: EditOp[],
): void {
  const n = aEnd - aStart
  const m = bEnd - bStart

  if (n === 0) {
    for (let j = bStart; j < bEnd; j += 1) {
      out.push({ kind: 'add', oldIndex: null, newIndex: j })
    }
    return
  }
  if (m === 0) {
    for (let i = aStart; i < aEnd; i += 1) {
      out.push({ kind: 'del', oldIndex: i, newIndex: null })
    }
    return
  }

  const snake = findMiddleSnake(a, aStart, aEnd, b, bStart, bEnd)
  if (!snake) {
    for (let i = aStart; i < aEnd; i += 1) {
      out.push({ kind: 'del', oldIndex: i, newIndex: null })
    }
    for (let j = bStart; j < bEnd; j += 1) {
      out.push({ kind: 'add', oldIndex: null, newIndex: j })
    }
    return
  }

  diffRange(a, aStart, snake.xStart, b, bStart, snake.yStart, out)
  for (let k = 0; k < snake.xEnd - snake.xStart; k += 1) {
    out.push({ kind: 'eq', oldIndex: snake.xStart + k, newIndex: snake.yStart + k })
  }
  diffRange(a, snake.xEnd, aEnd, b, snake.yEnd, bEnd, out)
}

interface Snake {
  readonly xStart: number
  readonly yStart: number
  readonly xEnd: number
  readonly yEnd: number
}

function findMiddleSnake(
  a: readonly LineToken[],
  aStart: number,
  aEnd: number,
  b: readonly LineToken[],
  bStart: number,
  bEnd: number,
): Snake | null {
  const n = aEnd - aStart
  const m = bEnd - bStart
  const delta = n - m
  const odd = (delta & 1) !== 0
  const maxD = Math.ceil((n + m) / 2)
  const offset = maxD + 1
  const size = 2 * maxD + 3

  const vf = new Int32Array(size)
  const vb = new Int32Array(size)
  vf.fill(-1)
  vb.fill(-1)
  vf[offset + 1] = 0
  vb[offset + 1] = 0

  for (let d = 0; d <= maxD; d += 1) {
    // Forward pass
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && vf[offset + k - 1] < vf[offset + k + 1])) {
        x = vf[offset + k + 1]
      } else {
        x = vf[offset + k - 1] + 1
      }
      let y = x - k
      const x0 = x
      const y0 = y
      while (x < n && y < m && a[aStart + x].raw === b[bStart + y].raw) {
        x += 1
        y += 1
      }
      vf[offset + k] = x

      if (odd) {
        const bk = delta - k
        if (bk >= -(d - 1) && bk <= d - 1) {
          const bx = n - vb[offset + bk]
          if (x >= bx) {
            return {
              xStart: aStart + x0,
              yStart: bStart + y0,
              xEnd: aStart + x,
              yEnd: bStart + y,
            }
          }
        }
      }
    }

    // Backward pass
    for (let k = -d; k <= d; k += 2) {
      let xRev: number
      if (k === -d || (k !== d && vb[offset + k - 1] < vb[offset + k + 1])) {
        xRev = vb[offset + k + 1]
      } else {
        xRev = vb[offset + k - 1] + 1
      }
      let yRev = xRev - k
      const xEndRel = n - xRev
      const yEndRel = m - yRev
      while (xRev < n && yRev < m && a[aEnd - 1 - xRev].raw === b[bEnd - 1 - yRev].raw) {
        xRev += 1
        yRev += 1
      }
      vb[offset + k] = xRev

      if (!odd) {
        const fk = delta - k
        if (fk >= -d && fk <= d) {
          const fx = vf[offset + fk]
          const bx = n - xRev
          if (fx >= bx) {
            return {
              xStart: aStart + (n - xRev),
              yStart: bStart + (m - yRev),
              xEnd: aStart + xEndRel,
              yEnd: bStart + yEndRel,
            }
          }
        }
      }
    }
  }

  return null
}

function renderHunkHeader(oldStart: number, oldCount: number, newStart: number, newCount: number): string {
  const oldRange = oldCount === 1 ? `${oldStart}` : `${oldStart},${oldCount}`
  const newRange = newCount === 1 ? `${newStart}` : `${newStart},${newCount}`
  return `@@ -${oldRange} +${newRange} @@`
}

export function createUnifiedDiff(
  path: string,
  beforeText: string | null,
  afterText: string | null,
  contextLines = 3,
): UnifiedDiffResult {
  const headerFrom = beforeText === null ? '/dev/null' : `a/${path}`
  const headerTo = afterText === null ? '/dev/null' : `b/${path}`

  if (beforeText === afterText) {
    return {
      path,
      headerFrom,
      headerTo,
      hunks: [],
      patch: '',
    }
  }

  const aTokens = beforeText === null ? [] : splitLinesExact(beforeText)
  const bTokens = afterText === null ? [] : splitLinesExact(afterText)
  const ops = myersDiffTokens(aTokens, bTokens)

  // Convert ops into indexed entries with 1-based line numbers.
  interface IndexedOp {
    readonly kind: 'eq' | 'del' | 'add'
    readonly oldLine: number | null
    readonly newLine: number | null
    readonly token: LineToken
  }

  const indexed: IndexedOp[] = []
  let oldCursor = 0
  let newCursor = 0
  for (const op of ops) {
    if (op.kind === 'eq') {
      oldCursor += 1
      newCursor += 1
      indexed.push({ kind: 'eq', oldLine: oldCursor, newLine: newCursor, token: aTokens[op.oldIndex!] })
    } else if (op.kind === 'del') {
      oldCursor += 1
      indexed.push({ kind: 'del', oldLine: oldCursor, newLine: null, token: aTokens[op.oldIndex!] })
    } else {
      newCursor += 1
      indexed.push({ kind: 'add', oldLine: null, newLine: newCursor, token: bTokens[op.newIndex!] })
    }
  }

  // Group changed ops into hunks with contextLines.
  const changeIndices: number[] = []
  for (let i = 0; i < indexed.length; i += 1) {
    if (indexed[i].kind !== 'eq') changeIndices.push(i)
  }

  if (changeIndices.length === 0) {
    return { path, headerFrom, headerTo, hunks: [], patch: '' }
  }

  const groups: Array<{ start: number; end: number }> = []
  let curStart = Math.max(0, changeIndices[0] - contextLines)
  let curEnd = Math.min(indexed.length - 1, changeIndices[0] + contextLines)

  for (let k = 1; k < changeIndices.length; k += 1) {
    const nextStart = Math.max(0, changeIndices[k] - contextLines)
    const nextEnd = Math.min(indexed.length - 1, changeIndices[k] + contextLines)
    if (nextStart <= curEnd + 1) {
      curEnd = nextEnd
    } else {
      groups.push({ start: curStart, end: curEnd })
      curStart = nextStart
      curEnd = nextEnd
    }
  }
  groups.push({ start: curStart, end: curEnd })

  const hunks: DiffHunk[] = []
  const patchLines: string[] = [`--- ${headerFrom}`, `+++ ${headerTo}`]

  for (const grp of groups) {
    const slice = indexed.slice(grp.start, grp.end + 1)
    let oldCount = 0
    let newCount = 0
    let firstOld: number | null = null
    let firstNew: number | null = null

    for (const item of slice) {
      if (item.kind === 'eq' || item.kind === 'del') {
        oldCount += 1
        if (firstOld === null) firstOld = item.oldLine
      }
      if (item.kind === 'eq' || item.kind === 'add') {
        newCount += 1
        if (firstNew === null) firstNew = item.newLine
      }
    }

    // Compute exact 1-based start when one side has 0 lines in this hunk.
    let oldStart = firstOld ?? 0
    if (oldCount === 0) {
      let prevOld = 0
      for (let i = 0; i < grp.start; i += 1) {
        if (indexed[i].oldLine !== null) prevOld = indexed[i].oldLine!
      }
      oldStart = prevOld
    }
    let newStart = firstNew ?? 0
    if (newCount === 0) {
      let prevNew = 0
      for (let i = 0; i < grp.start; i += 1) {
        if (indexed[i].newLine !== null) prevNew = indexed[i].newLine!
      }
      newStart = prevNew
    }

    // Standard git convention: for non-empty side starting at line 1, start=1; for empty file, start=0,count=0
    if (oldCount > 0 && oldStart === 0) oldStart = 1
    if (newCount > 0 && newStart === 0) newStart = 1

    const diffLines: DiffLineMapping[] = []
    patchLines.push(renderHunkHeader(oldStart, oldCount, newStart, newCount))

    // Order within each contiguous change run: deletions before additions (git unified style)
    let idx = 0
    while (idx < slice.length) {
      if (slice[idx].kind === 'eq') {
        const item = slice[idx]
        diffLines.push({
          kind: 'context',
          oldLine: item.oldLine,
          newLine: item.newLine,
          content: item.token.body,
          hasNewline: item.token.hasNewline,
        })
        patchLines.push(` ${item.token.body}`)
        if (!item.token.hasNewline) {
          patchLines.push('\\ No newline at end of file')
        }
        idx += 1
      } else {
        const dels: IndexedOp[] = []
        const adds: IndexedOp[] = []
        while (idx < slice.length && slice[idx].kind !== 'eq') {
          if (slice[idx].kind === 'del') dels.push(slice[idx])
          else adds.push(slice[idx])
          idx += 1
        }
        for (const item of dels) {
          diffLines.push({
            kind: 'del',
            oldLine: item.oldLine,
            newLine: null,
            content: item.token.body,
            hasNewline: item.token.hasNewline,
          })
          patchLines.push(`-${item.token.body}`)
          if (!item.token.hasNewline) {
            patchLines.push('\\ No newline at end of file')
          }
        }
        for (const item of adds) {
          diffLines.push({
            kind: 'add',
            oldLine: null,
            newLine: item.newLine,
            content: item.token.body,
            hasNewline: item.token.hasNewline,
          })
          patchLines.push(`+${item.token.body}`)
          if (!item.token.hasNewline) {
            patchLines.push('\\ No newline at end of file')
          }
        }
      }
    }

    hunks.push({
      oldStart,
      oldCount,
      newStart,
      newCount,
      lines: diffLines,
    })
  }

  return {
    path,
    headerFrom,
    headerTo,
    hunks,
    patch: patchLines.join('\n') + '\n',
  }
}
