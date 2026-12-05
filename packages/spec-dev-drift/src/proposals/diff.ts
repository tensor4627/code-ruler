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

export function splitLinesRaw(text: string): string[] {
  if (text.length === 0) return []
  const lines: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines.push(text.slice(start, i + 1))
      start = i + 1
    }
  }
  if (start < text.length) {
    lines.push(text.slice(start))
  }
  return lines
}

function lineHasNewline(raw: string): boolean {
  return raw.length > 0 && raw.charCodeAt(raw.length - 1) === 10
}

function lineBody(raw: string, hasNl: boolean): string {
  return hasNl ? raw.slice(0, raw.length - 1) : raw
}

interface EditOp {
  readonly kind: 'eq' | 'del' | 'add'
  readonly oldIndex: number | null
  readonly newIndex: number | null
}

/**
 * Bounded fast-path Myers trace for small edit distances (D <= maxFastD) directly on string slices,
 * avoiding Map interning overhead when edits are sparse on large files.
 */
function trySmallEditMyers(
  a: readonly string[],
  aStart: number,
  n: number,
  b: readonly string[],
  bStart: number,
  m: number,
  maxFastD: number,
  out: EditOp[],
): boolean {
  if (Math.abs(n - m) > maxFastD) return false

  const offset = maxFastD + 1
  const v = new Int32Array(2 * offset + 1)
  v.fill(-1)
  v[offset + 1] = 0
  const trace: Int32Array[] = []

  let finalD = -1
  outer: for (let d = 0; d <= maxFastD; d += 1) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1]
      } else {
        x = v[offset + k - 1] + 1
      }
      let y = x - k
      if (x > n || y > m) {
        v[offset + k] = x
        continue
      }
      while (x < n && y < m && a[aStart + x] === b[bStart + y]) {
        x += 1
        y += 1
      }
      v[offset + k] = x
      if (x === n && y === m) {
        finalD = d
        break outer
      }
    }
  }

  if (finalD === -1) return false

  const reversed: EditOp[] = []
  let x = n
  let y = m
  for (let d = finalD; d >= 0; d -= 1) {
    const vPrev = trace[d]
    const k = x - y
    let prevK: number
    if (k === -d || (k !== d && vPrev[offset + k - 1] < vPrev[offset + k + 1])) {
      prevK = k + 1
    } else {
      prevK = k - 1
    }
    const prevX = vPrev[offset + prevK]
    const prevY = prevX - prevK

    while (x > prevX && y > prevY) {
      x -= 1
      y -= 1
      reversed.push({ kind: 'eq', oldIndex: aStart + x, newIndex: bStart + y })
    }

    if (d > 0) {
      if (x === prevX) {
        y -= 1
        reversed.push({ kind: 'add', oldIndex: null, newIndex: bStart + y })
      } else {
        x -= 1
        reversed.push({ kind: 'del', oldIndex: aStart + x, newIndex: null })
      }
    }
  }

  for (let i = reversed.length - 1; i >= 0; i -= 1) {
    out.push(reversed[i])
  }
  return true
}

interface Snake {
  readonly sx: number
  readonly sy: number
  readonly u: number
  readonly v: number
  readonly d: number
}

/**
 * Find the middle snake in Myers 1986 §4b divide-and-conquer linear-space algorithm.
 * Returns coordinates relative to a[aStart..aStart+n) and b[bStart..bStart+m).
 */
function findMiddleSnake(
  a: Int32Array,
  aStart: number,
  n: number,
  b: Int32Array,
  bStart: number,
  m: number,
  vf: Int32Array,
  vb: Int32Array,
): Snake {
  const delta = n - m
  const odd = (delta & 1) !== 0
  const maxD = Math.ceil((n + m) / 2)
  const off = maxD + 1

  vf[off + 1] = 0
  vb[off + 1] = 0

  for (let d = 0; d <= maxD; d += 1) {
    // Forward pass
    for (let k = -d; k <= d; k += 2) {
      let xAfterEdit: number
      if (k === -d || (k !== d && vf[off + k - 1] < vf[off + k + 1])) {
        xAfterEdit = vf[off + k + 1]
      } else {
        xAfterEdit = vf[off + k - 1] + 1
      }
      const yAfterEdit = xAfterEdit - k
      let x = xAfterEdit
      let y = yAfterEdit
      while (x < n && y < m && a[aStart + x] === b[bStart + y]) {
        x += 1
        y += 1
      }
      vf[off + k] = x

      if (odd) {
        const c = delta - k
        if (c >= -(d - 1) && c <= d - 1) {
          const bx = vb[off + c]
          if (x + bx >= n) {
            return { sx: xAfterEdit, sy: yAfterEdit, u: x, v: y, d: 2 * d - 1 }
          }
        }
      }
    }

    // Backward pass
    for (let c = -d; c <= d; c += 2) {
      let bxAfterEdit: number
      if (c === -d || (c !== d && vb[off + c - 1] < vb[off + c + 1])) {
        bxAfterEdit = vb[off + c + 1]
      } else {
        bxAfterEdit = vb[off + c - 1] + 1
      }
      const byAfterEdit = bxAfterEdit - c
      let bx = bxAfterEdit
      let by = byAfterEdit
      while (bx < n && by < m && a[aStart + n - 1 - bx] === b[bStart + m - 1 - by]) {
        bx += 1
        by += 1
      }
      vb[off + c] = bx

      if (!odd) {
        const k = delta - c
        if (k >= -d && k <= d) {
          const fx = vf[off + k]
          if (fx + bx >= n) {
            return {
              sx: n - bx,
              sy: m - by,
              u: n - bxAfterEdit,
              v: m - byAfterEdit,
              d: 2 * d,
            }
          }
        }
      }
    }
  }

  throw new Error('Myers middle snake search failed to converge.')
}

function diffRangeLinear(
  a: Int32Array,
  aStart: number,
  aLen: number,
  b: Int32Array,
  bStart: number,
  bLen: number,
  vf: Int32Array,
  vb: Int32Array,
  out: EditOp[],
): void {
  let prefix = 0
  while (prefix < aLen && prefix < bLen && a[aStart + prefix] === b[bStart + prefix]) {
    out.push({ kind: 'eq', oldIndex: aStart + prefix, newIndex: bStart + prefix })
    prefix += 1
  }

  let suffix = 0
  while (
    suffix < aLen - prefix &&
    suffix < bLen - prefix &&
    a[aStart + aLen - 1 - suffix] === b[bStart + bLen - 1 - suffix]
  ) {
    suffix += 1
  }

  const n = aLen - prefix - suffix
  const m = bLen - prefix - suffix
  const midA = aStart + prefix
  const midB = bStart + prefix

  if (n === 0) {
    for (let j = 0; j < m; j += 1) {
      out.push({ kind: 'add', oldIndex: null, newIndex: midB + j })
    }
  } else if (m === 0) {
    for (let i = 0; i < n; i += 1) {
      out.push({ kind: 'del', oldIndex: midA + i, newIndex: null })
    }
  } else {
    const snake = findMiddleSnake(a, midA, n, b, midB, m, vf, vb)
    diffRangeLinear(a, midA, snake.sx, b, midB, snake.sy, vf, vb, out)
    const snakeLen = snake.u - snake.sx
    for (let i = 0; i < snakeLen; i += 1) {
      out.push({ kind: 'eq', oldIndex: midA + snake.sx + i, newIndex: midB + snake.sy + i })
    }
    diffRangeLinear(a, midA + snake.u, n - snake.u, b, midB + snake.v, m - snake.v, vf, vb, out)
  }

  for (let i = 0; i < suffix; i += 1) {
    out.push({
      kind: 'eq',
      oldIndex: midA + n + i,
      newIndex: midB + m + i,
    })
  }
}

/**
 * Linear-space Myers diff with small-D direct fast path and line-interned divide-and-conquer fallback.
 */
function myersDiffLines(a: readonly string[], b: readonly string[]): EditOp[] {
  const ops: EditOp[] = []

  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    ops.push({ kind: 'eq', oldIndex: prefix, newIndex: prefix })
    prefix += 1
  }

  let suffix = 0
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const n = a.length - prefix - suffix
  const m = b.length - prefix - suffix

  if (n === 0) {
    for (let j = 0; j < m; j += 1) {
      ops.push({ kind: 'add', oldIndex: null, newIndex: prefix + j })
    }
  } else if (m === 0) {
    for (let i = 0; i < n; i += 1) {
      ops.push({ kind: 'del', oldIndex: prefix + i, newIndex: null })
    }
  } else if (!trySmallEditMyers(a, prefix, n, b, prefix, m, 8, ops)) {
    const lineIds = new Map<string, number>()
    let nextId = 1
    const aIds = new Int32Array(n)
    for (let i = 0; i < n; i += 1) {
      const raw = a[prefix + i]
      let id = lineIds.get(raw)
      if (id === undefined) {
        id = nextId
        nextId += 1
        lineIds.set(raw, id)
      }
      aIds[i] = id
    }
    const bIds = new Int32Array(m)
    for (let j = 0; j < m; j += 1) {
      const raw = b[prefix + j]
      let id = lineIds.get(raw)
      if (id === undefined) {
        id = nextId
        nextId += 1
        lineIds.set(raw, id)
      }
      bIds[j] = id
    }

    const scratchLen = 2 * Math.ceil((n + m) / 2) + 5
    const vf = new Int32Array(scratchLen)
    const vb = new Int32Array(scratchLen)
    const midOps: EditOp[] = []
    diffRangeLinear(aIds, 0, n, bIds, 0, m, vf, vb, midOps)
    for (const op of midOps) {
      ops.push({
        kind: op.kind,
        oldIndex: op.oldIndex !== null ? prefix + op.oldIndex : null,
        newIndex: op.newIndex !== null ? prefix + op.newIndex : null,
      })
    }
  }

  for (let i = 0; i < suffix; i += 1) {
    ops.push({
      kind: 'eq',
      oldIndex: a.length - suffix + i,
      newIndex: b.length - suffix + i,
    })
  }

  return ops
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
  if (!Number.isFinite(contextLines) || contextLines < 0) {
    throw new RangeError(`contextLines must be a finite non-negative number (received ${contextLines}).`)
  }
  const ctx = Math.floor(contextLines)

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

  const aLines = beforeText === null ? [] : splitLinesRaw(beforeText)
  const bLines = afterText === null ? [] : splitLinesRaw(afterText)
  const ops = myersDiffLines(aLines, bLines)

  interface IndexedOp {
    readonly kind: 'eq' | 'del' | 'add'
    readonly oldLine: number | null
    readonly newLine: number | null
    readonly raw: string
  }

  const indexed: IndexedOp[] = new Array(ops.length)
  let oldCursor = 0
  let newCursor = 0
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i]
    if (op.kind === 'eq') {
      oldCursor += 1
      newCursor += 1
      indexed[i] = { kind: 'eq', oldLine: oldCursor, newLine: newCursor, raw: aLines[op.oldIndex!] }
    } else if (op.kind === 'del') {
      oldCursor += 1
      indexed[i] = { kind: 'del', oldLine: oldCursor, newLine: null, raw: aLines[op.oldIndex!] }
    } else {
      newCursor += 1
      indexed[i] = { kind: 'add', oldLine: null, newLine: newCursor, raw: bLines[op.newIndex!] }
    }
  }

  // Group changed ops into hunks with contextLines.
  const changeIndices: number[] = []
  for (let i = 0; i < indexed.length; i += 1) {
    if (indexed[i].kind !== 'eq') changeIndices.push(i)
  }

  if (changeIndices.length === 0) {
    // Empty file creation (null -> '') or deletion ('' -> null) still changes existence.
    const metaLines: string[] = [`diff --git a/${path} b/${path}`]
    if (beforeText === null && afterText === '') {
      metaLines.push('new file mode 100644')
    } else if (beforeText === '' && afterText === null) {
      metaLines.push('deleted file mode 100644')
    }
    metaLines.push(`--- ${headerFrom}`, `+++ ${headerTo}`)
    return {
      path,
      headerFrom,
      headerTo,
      hunks: [],
      patch: metaLines.join('\n') + '\n',
    }
  }

  const groups: Array<{ start: number; end: number }> = []
  let curStart = Math.max(0, changeIndices[0] - ctx)
  let curEnd = Math.min(indexed.length - 1, changeIndices[0] + ctx)

  for (let k = 1; k < changeIndices.length; k += 1) {
    const nextStart = Math.max(0, changeIndices[k] - ctx)
    const nextEnd = Math.min(indexed.length - 1, changeIndices[k] + ctx)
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
    let oldCount = 0
    let newCount = 0
    let firstOld: number | null = null
    let firstNew: number | null = null

    for (let i = grp.start; i <= grp.end; i += 1) {
      const item = indexed[i]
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
      for (let i = grp.start - 1; i >= 0; i -= 1) {
        if (indexed[i].oldLine !== null) {
          prevOld = indexed[i].oldLine!
          break
        }
      }
      oldStart = prevOld
    }
    let newStart = firstNew ?? 0
    if (newCount === 0) {
      let prevNew = 0
      for (let i = grp.start - 1; i >= 0; i -= 1) {
        if (indexed[i].newLine !== null) {
          prevNew = indexed[i].newLine!
          break
        }
      }
      newStart = prevNew
    }

    if (oldCount > 0 && oldStart === 0) oldStart = 1
    if (newCount > 0 && newStart === 0) newStart = 1

    const diffLines: DiffLineMapping[] = []
    patchLines.push(renderHunkHeader(oldStart, oldCount, newStart, newCount))

    // Order within each contiguous change run: deletions before additions (git unified style)
    let idx = grp.start
    while (idx <= grp.end) {
      if (indexed[idx].kind === 'eq') {
        const item = indexed[idx]
        const hasNl = lineHasNewline(item.raw)
        const body = lineBody(item.raw, hasNl)
        diffLines.push({
          kind: 'context',
          oldLine: item.oldLine,
          newLine: item.newLine,
          content: body,
          hasNewline: hasNl,
        })
        patchLines.push(` ${body}`)
        if (!hasNl) {
          patchLines.push('\\ No newline at end of file')
        }
        idx += 1
      } else {
        const dels: IndexedOp[] = []
        const adds: IndexedOp[] = []
        while (idx <= grp.end && indexed[idx].kind !== 'eq') {
          if (indexed[idx].kind === 'del') dels.push(indexed[idx])
          else adds.push(indexed[idx])
          idx += 1
        }
        for (const item of dels) {
          const hasNl = lineHasNewline(item.raw)
          const body = lineBody(item.raw, hasNl)
          diffLines.push({
            kind: 'del',
            oldLine: item.oldLine,
            newLine: null,
            content: body,
            hasNewline: hasNl,
          })
          patchLines.push(`-${body}`)
          if (!hasNl) {
            patchLines.push('\\ No newline at end of file')
          }
        }
        for (const item of adds) {
          const hasNl = lineHasNewline(item.raw)
          const body = lineBody(item.raw, hasNl)
          diffLines.push({
            kind: 'add',
            oldLine: null,
            newLine: item.newLine,
            content: body,
            hasNewline: hasNl,
          })
          patchLines.push(`+${body}`)
          if (!hasNl) {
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

const HUNK_HEADER = String.raw`@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`
const HUNK_HEADER_RE = new RegExp(`^${HUNK_HEADER}`)
const HUNK_HEADER_AT_OFFSET_RE = new RegExp(HUNK_HEADER, 'y')

/**
 * Count unified diff hunks in a stored patch without allocating DiffLineMapping arrays.
 */
export function countUnifiedDiffHunks(diffPatch: string): number {
  let count = 0
  let lineStart = 0
  do {
    HUNK_HEADER_AT_OFFSET_RE.lastIndex = lineStart
    if (HUNK_HEADER_AT_OFFSET_RE.test(diffPatch)) count += 1
    lineStart = diffPatch.indexOf('\n@@ -', lineStart) + 1
  } while (lineStart > 0)
  return count
}

/**
 * Parse stored unified diff patch text directly into DiffHunk[] without recomputing Myers diff.
 */
export function parseUnifiedDiffHunks(diffPatch: string): DiffHunk[] {
  if (!diffPatch) return []

  const rawLines = diffPatch.split('\n')
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop()
  }

  const hunks: DiffHunk[] = []
  let i = 0
  while (i < rawLines.length) {
    const hdr = HUNK_HEADER_RE.exec(rawLines[i])
    if (!hdr) {
      i += 1
      continue
    }

    const oldStart = Number.parseInt(hdr[1], 10)
    const oldCount = hdr[2] !== undefined ? Number.parseInt(hdr[2], 10) : 1
    const newStart = Number.parseInt(hdr[3], 10)
    const newCount = hdr[4] !== undefined ? Number.parseInt(hdr[4], 10) : 1
    let oldCursor = oldStart
    let newCursor = newStart
    const lines: DiffLineMapping[] = []
    i += 1

    while (i < rawLines.length && !rawLines[i].startsWith('@@ ')) {
      const line = rawLines[i]
      if (line.length === 0) {
        i += 1
        continue
      }
      const marker = line[0]
      if (marker !== ' ' && marker !== '-' && marker !== '+') {
        break
      }
      const content = line.slice(1)
      const noEol = i + 1 < rawLines.length && rawLines[i + 1] === '\\ No newline at end of file'
      const hasNewline = !noEol

      if (marker === ' ') {
        lines.push({
          kind: 'context',
          oldLine: oldCursor,
          newLine: newCursor,
          content,
          hasNewline,
        })
        oldCursor += 1
        newCursor += 1
      } else if (marker === '-') {
        lines.push({
          kind: 'del',
          oldLine: oldCursor,
          newLine: null,
          content,
          hasNewline,
        })
        oldCursor += 1
      } else {
        lines.push({
          kind: 'add',
          oldLine: null,
          newLine: newCursor,
          content,
          hasNewline,
        })
        newCursor += 1
      }

      i += noEol ? 2 : 1
    }

    hunks.push({
      oldStart,
      oldCount,
      newStart,
      newCount,
      lines,
    })
  }

  return hunks
}
