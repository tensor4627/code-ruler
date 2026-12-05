import { lexer, type MarkedToken, type Token, type Tokens } from 'marked'
import type { ReviewFileDto } from './api.ts'
import {
  anchorReviewText,
  createReviewTextIndex,
  renderLocatedReviewText,
  reviewMarksForSide,
  type ReviewTextAnchor,
  type ReviewTextCharacter,
  type ReviewTextIndex,
  type ReviewTextMark,
} from './review-text-anchors.ts'
import { reviewMarksInRange } from './review-text-index.ts'
import { Fragment, h, React } from './runtime.ts'

type RevisionSide = 'before' | 'after'
type RevisionLayout = 'unified' | 'split'

interface MarkdownBlock {
  readonly token: MarkedToken
  readonly startOffset: number
  readonly endOffset: number
  readonly startLine: number
  readonly endLine: number
  readonly changed: boolean
}

interface RenderedRevision {
  readonly kind: 'rendered'
  readonly index: ReviewTextIndex
  readonly blocks: readonly MarkdownBlock[]
  readonly lineCount: number
}

type UnavailableRevision =
  | { readonly kind: 'absent' | 'empty' | 'missing' }
  | { readonly kind: 'unrenderable'; readonly source: string }

type MarkdownRevision = RenderedRevision | UnavailableRevision
type ChangedLines = Readonly<Record<RevisionSide, ReadonlySet<number>>>
type RevisionPaint = Readonly<Record<RevisionSide, MarkdownPaint>>

interface MarkdownPaint {
  readonly marks: readonly ReviewTextMark[]
  readonly numbered: Set<string>
}

interface MarkdownLocation {
  readonly index: ReviewTextIndex
  readonly source: string
  readonly paint: MarkdownPaint
  readonly end: number
  cursor: number
}

export function isMarkdownReviewPath(path: string): boolean {
  return /\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(path)
}

function decodeCharacterReferences(text: string): string {
  if (!text.includes('&')) return text
  const decoder = document.createElement('textarea')
  // Only character references reach the decoder. HTML tokens render as literal text.
  return text.replace(/&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, (reference) => {
    decoder.innerHTML = reference
    return decoder.value
  })
}

function safeLink(href: string): string | undefined {
  try {
    const url = new URL(href)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
    return url.username || url.password ? undefined : url.href
  } catch {
    return undefined
  }
}

function findWithin(location: MarkdownLocation, text: string): number {
  const offset = location.source.indexOf(text, location.cursor)
  return offset !== -1 && offset + text.length <= location.end ? offset : -1
}

function projectCharacters(value: string, location: MarkdownLocation, codeSpan: boolean): ReviewTextCharacter[] | undefined {
  const { source, end } = location
  for (let start = location.cursor; start < end; start += 1) {
    const positions: ReviewTextCharacter[] = []
    let cursor = start
    let index = 0
    while (index < value.length && cursor < end) {
      const char = value[index]
      // Nested list/blockquote tokens omit source prefixes on continuation lines.
      if (index > 0 && value[index - 1] === '\n') {
        while (cursor < end && source[cursor] !== char && /[\t >]/.test(source[cursor])) cursor += 1
      }
      if (cursor >= end) break
      const reference = source[cursor] === '&'
        ? /^&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.exec(source.slice(cursor, Math.min(end, cursor + 40)))?.[0]
        : undefined
      const decoded = reference && decodeCharacterReferences(reference)
      if (reference && decoded && decoded !== reference && value.startsWith(decoded, index)) {
        const after = cursor + reference.length
        for (let unit = 0; unit < decoded.length; unit += 1) positions.push({ start: cursor, end: after })
        cursor = after
        index += decoded.length
      } else if (source[cursor] === char || (codeSpan && source[cursor] === '\n' && char === ' ')) {
        positions.push({ start: cursor, end: cursor + 1 })
        cursor += 1
        index += 1
      } else if (source[cursor] === '\\' && cursor + 1 < end && source[cursor + 1] === char) {
        positions.push({ start: cursor, end: cursor + 2 })
        cursor += 2
        index += 1
      } else {
        break
      }
    }
    if (index === value.length) return positions
  }
  return undefined
}

function renderSelectableText(value: string, location: MarkdownLocation, key: number, codeSpan = false): unknown {
  if (!value) return value
  const literal = findWithin(location, value)
  const positions = literal >= 0 ? literal : projectCharacters(value, location, codeSpan)
  if (positions === undefined) return value
  const end = typeof positions === 'number' ? positions + value.length : positions.at(-1)?.end
  if (end !== undefined) location.cursor = end
  return renderProjectedText(value, location, key, positions)
}

function renderProjectedText(value: string, location: MarkdownLocation, key: number, positions: number | readonly ReviewTextCharacter[]) {
  return renderLocatedReviewText({
    key,
    value,
    positions,
    index: location.index,
    marks: location.paint.marks,
    badge: (mark) => {
      if (location.paint.numbered.has(mark.annotationId)) return false
      location.paint.numbered.add(mark.annotationId)
      return true
    },
  })
}

function renderTokens(tokens: readonly Token[], location: MarkdownLocation): unknown[] {
  return tokens.map((token, index) => renderToken(token as MarkedToken, index, location))
}

function renderTableRow(cells: readonly Tokens.TableCell[], key: number, location: MarkdownLocation) {
  const nextLine = location.source.indexOf('\n', location.cursor)
  const rowEnd = nextLine < 0 ? location.end : Math.min(location.end, nextLine)
  const row = { ...location, end: rowEnd }
  const cellNodes = cells.map((cell, index) => h(
    cell.header ? 'th' : 'td',
    { key: index, style: cell.align ? { textAlign: cell.align } : undefined },
    renderTokens(cell.tokens, row),
  ))
  location.cursor = Math.min(location.end, rowEnd + 1)
  return h('tr', { key }, cellNodes)
}

function renderTable(token: Tokens.Table, key: number, location: MarkdownLocation) {
  const header = renderTableRow(token.header, 0, location)
  const delimiterEnd = location.source.indexOf('\n', location.cursor)
  location.cursor = delimiterEnd < 0 ? location.end : Math.min(location.end, delimiterEnd + 1)
  return h('div', { key, className: 'cr-markdown-preview-table' }, h('table', null,
    h('thead', null, header),
    h('tbody', null, token.rows.map((row, index) => renderTableRow(row, index, location))),
  ))
}

function codeContentLocation(token: Tokens.Code | Tokens.Codespan, location: MarkdownLocation): MarkdownLocation {
  if (token.type === 'codespan') {
    const length = /^`+/.exec(token.raw)?.[0].length ?? 0
    return { ...location, cursor: location.cursor + length, end: location.end - length }
  }
  const firstBreak = location.source.indexOf('\n', location.cursor)
  if (!/^[ \t]{0,3}(?:`{3,}|~{3,})/.test(token.raw) || firstBreak < 0 || firstBreak >= location.end) return location
  return { ...location, cursor: firstBreak + 1 }
}

function renderToken(token: MarkedToken, key: number, parent: MarkdownLocation): unknown {
  const start = findWithin(parent, token.raw)
  if (start === -1) return renderTokenContent(token, key, parent)
  const end = start + token.raw.length
  const content = renderTokenContent(token, key, { ...parent, cursor: start, end })
  parent.cursor = end
  return content
}

function renderTokenContent(token: MarkedToken, key: number, location: MarkdownLocation): unknown {
  switch (token.type) {
    case 'heading':
      return h(`h${token.depth}`, { key }, renderTokens(token.tokens, location))
    case 'paragraph':
      return h('p', { key }, renderTokens(token.tokens, location))
    case 'blockquote':
      return h('blockquote', { key }, renderTokens(token.tokens, location))
    case 'list':
      return h(
        token.ordered ? 'ol' : 'ul',
        { key, start: token.ordered ? token.start : undefined },
        renderTokens(token.items, location),
      )
    case 'list_item':
      return h('li', { key },
        token.task ? h('input', { checked: Boolean(token.checked), disabled: true, type: 'checkbox' }) : null,
        renderTokens(token.tokens, location),
      )
    case 'table':
      return renderTable(token, key, location)
    case 'code':
      return h('pre', { key }, h('code', null, renderSelectableText(token.text, codeContentLocation(token, location), 0)))
    case 'html':
      return token.block
        ? h('pre', { key }, h('code', null, renderSelectableText(token.text, location, 0)))
        : renderSelectableText(token.text, location, key)
    case 'codespan':
      return h('code', { key }, renderSelectableText(token.text, codeContentLocation(token, location), 0, true))
    case 'del':
    case 'em':
    case 'strong':
      return h(token.type, { key }, renderTokens(token.tokens, location))
    case 'br':
    case 'hr':
      return h(token.type, { key })
    case 'link': {
      const href = safeLink(token.href)
      return h(
        href ? 'a' : 'span',
        href ? { key, href, target: '_blank', rel: 'noopener noreferrer' } : { key },
        renderTokens(token.tokens, location),
      )
    }
    case 'image':
      return h('span', { key, className: 'cr-markdown-preview-image' }, renderSelectableText(decodeCharacterReferences(token.text), location, 0) || '图像')
    case 'text':
      return token.tokens ? renderTokens(token.tokens, location) : renderSelectableText(decodeCharacterReferences(token.text), location, key)
    case 'escape': {
      const start = findWithin(location, token.raw)
      return start < 0 ? token.text : renderProjectedText(token.text, location, key, [{ start, end: start + token.raw.length }])
    }
    case 'def':
    case 'space':
      return null
  }
}

function newlineCount(text: string): number {
  return text.match(/\n/g)?.length ?? 0
}

export function reviewQuestionParagraph(file: ReviewFileDto, selection: ReviewTextAnchor): ReviewTextAnchor {
  const index = createReviewTextIndex(file, selection.lineSide)
  const source = index.source
  if (!source) return selection
  let start = index.lineStarts[selection.lineNumber - 1] ?? selection.startOffset
  let end = (index.lineStarts[selection.endLineNumber] ?? source.length + 1) - 1
  if (isMarkdownReviewPath(file.path)) {
    try {
      const blocks = parseMarkdown(index, source, new Set())
        .blocks.filter((block) => block.startOffset < selection.endOffset && block.endOffset > selection.startOffset)
      const first = blocks[0]
      const last = blocks.at(-1)
      if (first && last && first.token.type !== 'list' && last.token.type !== 'list') {
        start = first.startOffset
        end = last.endOffset
      }
    } catch {
      // The selected lines still provide a bounded anchor for malformed Markdown.
    }
  }
  start = Math.min(start, selection.startOffset)
  end = Math.max(end, selection.endOffset)
  return end - start <= 16_000 ? anchorReviewText(index, start, end) ?? selection : selection
}

function parseMarkdown(index: ReviewTextIndex, source: string, changedLines: ReadonlySet<number>): RenderedRevision {
  const blocks: MarkdownBlock[] = []
  let offset = 0
  let lineNumber = 1
  for (const item of lexer(source, { gfm: true })) {
    const token = item as MarkedToken
    const raw = token.raw.trimEnd()
    const start = source.indexOf(token.raw, offset)
    const startLine = lineNumber + (start < 0 ? 0 : newlineCount(source.slice(offset, start)))
    const endLine = startLine + newlineCount(raw)
    if (start !== -1) {
      offset = start + token.raw.length
      lineNumber = startLine + newlineCount(token.raw)
    }
    if (token.type === 'def' || token.type === 'space') continue
    let changed = false
    for (let line = startLine; line <= endLine; line += 1) {
      if (!changedLines.has(line)) continue
      changed = true
      break
    }
    // The lexer may attach blank separators to a heading or fence.
    const startOffset = start < 0 ? offset : start
    blocks.push({ token: { ...token, raw }, startOffset, endOffset: startOffset + raw.length, startLine, endLine, changed })
  }
  return { kind: 'rendered', index, blocks, lineCount: newlineCount(source) + 1 }
}

function collectChangedLines(file: ReviewFileDto): ChangedLines {
  const before = new Set<number>()
  const after = new Set<number>()
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'del' && line.oldLine !== null) before.add(line.oldLine)
      if (line.kind === 'add' && line.newLine !== null) after.add(line.newLine)
    }
  }
  return { before, after }
}

function readRevision(
  exists: boolean,
  index: ReviewTextIndex,
  changedLines: ReadonlySet<number>,
): MarkdownRevision {
  if (!exists) return { kind: 'absent' }
  const { source } = index
  if (source === null) return { kind: 'missing' }
  if (!source.trim()) return { kind: 'empty' }
  try {
    return parseMarkdown(index, source, changedLines)
  } catch {
    return { kind: 'unrenderable', source }
  }
}

function renderStatus(message: string) {
  return h('p', { className: 'cr-markdown-preview-empty' }, message)
}

function renderUnavailable(revision: UnavailableRevision, prefix = '') {
  switch (revision.kind) {
    case 'absent': return renderStatus(`${prefix}文件不存在`)
    case 'empty': return renderStatus(`${prefix}文档为空`)
    case 'missing': return renderStatus(`缺少${prefix || '该版本的'}完整内容，可切换到源码查看差异。`)
    case 'unrenderable':
      return h(Fragment, null,
        renderStatus(`${prefix || '此文档'}无法渲染，已显示源码。`),
        h('pre', null, revision.source),
      )
  }
}

function renderBlock(
  revision: RenderedRevision,
  block: MarkdownBlock,
  key: number,
  paint: MarkdownPaint,
  side?: RevisionSide,
  unified = false,
) {
  const changed = side ? ` cr-markdown-preview-changed cr-markdown-preview-${side}` : ''
  const className = `cr-markdown-preview-block${changed}`
  const content = renderTokenContent(block.token, 0, {
    index: revision.index,
    source: revision.index.source ?? '',
    cursor: block.startOffset,
    end: block.endOffset,
    paint,
  })
  if (!unified) return h('div', { key, className }, content)
  return h('div', { key, className: `${className} cr-markdown-preview-line` },
    side && h('span', {
      className: 'cr-markdown-preview-sign',
      role: 'img',
      'aria-label': side === 'before' ? '删除' : '新增',
    }, side === 'before' ? '−' : '+'),
    h('div', { className: 'cr-markdown-preview-block-body' }, content),
  )
}

function renderSplitPane(revision: MarkdownRevision, title: string, side: RevisionSide, paint: MarkdownPaint) {
  let content: unknown
  if (revision.kind !== 'rendered') {
    content = renderUnavailable(revision)
  } else if (revision.blocks.length === 0) {
    content = renderStatus('没有可渲染的 Markdown 内容')
  } else {
    content = revision.blocks.map((block, index) => renderBlock(revision, block, index, paint, block.changed ? side : undefined))
  }
  return h('section', { className: 'cr-markdown-preview-side' },
    h('div', { className: 'cr-markdown-preview-title' }, title),
    h('div', { className: 'cr-markdown-preview-content', tabIndex: 0, role: 'region', 'aria-label': `${title}的 Markdown` }, content),
  )
}

function alignLineOrders(oldCount: number, newCount: number, changes: ChangedLines) {
  const before = new Uint32Array(oldCount + 1)
  const after = new Uint32Array(newCount + 1)
  let oldLine = 1
  let newLine = 1
  let order = 1
  while (oldLine <= oldCount || newLine <= newCount) {
    // A contiguous replacement occupies one position. Its removed blocks sort first.
    if (changes.before.has(oldLine) || changes.after.has(newLine)) {
      while (changes.before.has(oldLine)) before[oldLine++] = order
      while (changes.after.has(newLine)) after[newLine++] = order
    } else {
      if (oldLine <= oldCount) before[oldLine++] = order
      if (newLine <= newCount) after[newLine++] = order
    }
    order += 1
  }
  return { before, after }
}

function mergeRevisions(before: RenderedRevision, after: RenderedRevision, changes: ChangedLines, paint: RevisionPaint) {
  const orders = alignLineOrders(before.lineCount, after.lineCount, changes)
  const merged: unknown[] = []
  let oldIndex = 0
  let newIndex = 0
  while (oldIndex < before.blocks.length && newIndex < after.blocks.length) {
    const removed = before.blocks[oldIndex]
    const added = after.blocks[newIndex]
    const oldOrder = orders.before[removed.startLine]
    const newOrder = orders.after[added.startLine]
    if (
      oldOrder === newOrder
      && orders.before[removed.endLine] === orders.after[added.endLine]
      && !removed.changed && !added.changed
      && removed.token.raw === added.token.raw
      && JSON.stringify(removed.token) === JSON.stringify(added.token)
    ) {
      // Resolved reference links can differ even when the source block itself is unchanged.
      const oldMarks = reviewMarksInRange(paint.before.marks, removed.startOffset, removed.endOffset)
      let mergedPaint = paint.after
      if (oldMarks.length > 0) {
        const delta = added.startOffset - removed.startOffset
        const newMarks = reviewMarksInRange(paint.after.marks, added.startOffset, added.endOffset)
        mergedPaint = {
          ...paint.after,
          marks: newMarks.concat(oldMarks.map((mark) => ({
            ...mark, startOffset: mark.startOffset + delta, endOffset: mark.endOffset + delta,
          }))),
        }
      }
      merged.push(renderBlock(after, added, merged.length, mergedPaint, undefined, true))
      oldIndex += 1
      newIndex += 1
    } else if (oldOrder <= newOrder) {
      merged.push(renderBlock(before, removed, merged.length, paint.before, 'before', true))
      oldIndex += 1
    } else {
      merged.push(renderBlock(after, added, merged.length, paint.after, 'after', true))
      newIndex += 1
    }
  }
  for (const block of before.blocks.slice(oldIndex)) merged.push(renderBlock(before, block, merged.length, paint.before, 'before', true))
  for (const block of after.blocks.slice(newIndex)) merged.push(renderBlock(after, block, merged.length, paint.after, 'after', true))
  return merged.length ? merged : renderStatus('没有可渲染的 Markdown 内容')
}

function renderSingleRevision(
  revision: RenderedRevision,
  side: RevisionSide,
  other: UnavailableRevision,
  otherTitle: string,
  paint: MarkdownPaint,
) {
  const partial = other.kind === 'missing' || other.kind === 'unrenderable'
  return h(Fragment, null,
    partial && renderUnavailable(other, otherTitle),
    revision.blocks.map((block, index) => renderBlock(revision, block, index, paint, !partial || block.changed ? side : undefined, true)),
    revision.blocks.length === 0 && renderStatus('没有可渲染的 Markdown 内容'),
  )
}

function renderUnified(before: MarkdownRevision, after: MarkdownRevision, changes: ChangedLines, paint: RevisionPaint) {
  if (before.kind === 'rendered') {
    return after.kind === 'rendered'
      ? mergeRevisions(before, after, changes, paint)
      : renderSingleRevision(before, 'before', after, '修订后', paint.before)
  }
  if (after.kind === 'rendered') return renderSingleRevision(after, 'after', before, '修订前', paint.after)
  if (before.kind === 'empty' && after.kind === 'empty') return renderUnavailable(after)
  return h(Fragment, null, renderUnavailable(before, '修订前'), renderUnavailable(after, '修订后'))
}

export function MarkdownRevisionPreview({
  file,
  layout = 'unified',
  marks = [],
}: {
  readonly file: ReviewFileDto
  readonly layout?: RevisionLayout
  readonly marks?: readonly ReviewTextMark[]
}) {
  const { before, after, changes } = React.useMemo(() => {
    const changes = collectChangedLines(file)
    const before = readRevision(file.beforeExists, createReviewTextIndex(file, 'old'), changes.before)
    const after = readRevision(file.afterExists, createReviewTextIndex(file, 'new'), changes.after)
    return { before, after, changes }
  }, [file])
  return React.useMemo(() => {
    const numbered = new Set<string>()
    const paint = {
      before: { marks: before.kind === 'rendered' ? reviewMarksForSide(before.index, marks) : [], numbered },
      after: { marks: after.kind === 'rendered' ? reviewMarksForSide(after.index, marks) : [], numbered },
    }
    if (layout === 'unified') {
      return h('div', { className: 'cr-markdown-preview cr-markdown-preview-unified' },
        h('section', { className: 'cr-markdown-preview-side cr-markdown-preview-content', tabIndex: 0, role: 'region', 'aria-label': 'Markdown 修订' },
          renderUnified(before, after, changes, paint)),
      )
    }
    return h('div', { className: 'cr-markdown-preview' },
      renderSplitPane(before, '修订前', 'before', paint.before),
      renderSplitPane(after, '修订后', 'after', paint.after),
    )
  }, [before, after, changes, layout, marks])
}
