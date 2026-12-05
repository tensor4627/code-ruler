import { lexer, type MarkedToken, type Token, type Tokens } from 'marked'
import { Fragment, h, React } from './runtime.ts'

function safeLink(href: string): string | undefined {
  try {
    const url = new URL(href)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
    return url.username || url.password ? undefined : url.href
  } catch {
    return undefined
  }
}

let entityDecoder: HTMLTextAreaElement | null = null

function decodeEntities(text: string): string {
  if (!text.includes('&') || typeof document === 'undefined') return text
  entityDecoder ??= document.createElement('textarea')
  const decoder = entityDecoder
  return text.replace(/&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, (ref) => {
    decoder.innerHTML = ref
    return decoder.value
  })
}

function renderInline(tokens: readonly Token[]): unknown[] {
  return tokens.map((raw, idx) => {
    const token = raw as MarkedToken
    switch (token.type) {
      case 'codespan':
        return h('code', { key: idx }, token.text)
      case 'strong':
        return h('strong', { key: idx }, renderInline(token.tokens))
      case 'em':
        return h('em', { key: idx }, renderInline(token.tokens))
      case 'del':
        return h('del', { key: idx }, renderInline(token.tokens))
      case 'br':
        return h('br', { key: idx })
      case 'escape':
        return token.text
      case 'link': {
        const href = safeLink(token.href)
        return h(
          href ? 'a' : 'span',
          href ? { key: idx, href, target: '_blank', rel: 'noopener noreferrer' } : { key: idx },
          renderInline(token.tokens),
        )
      }
      case 'image':
        return h('span', { key: idx, className: 'cr-markdown-preview-image' }, decodeEntities(token.text) || '图像')
      case 'html':
        return token.text
      case 'text':
        return token.tokens ? renderInline(token.tokens) : decodeEntities(token.text)
      default:
        return 'raw' in token ? String(token.raw) : null
    }
  })
}

function renderTable(token: Tokens.Table, key: number) {
  return h(
    'div',
    { key, className: 'cr-markdown-preview-table' },
    h(
      'table',
      null,
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          token.header.map((cell, cIdx) =>
            h('th', { key: cIdx, style: cell.align ? { textAlign: cell.align } : undefined }, renderInline(cell.tokens)),
          ),
        ),
      ),
      h(
        'tbody',
        null,
        token.rows.map((row, rIdx) =>
          h(
            'tr',
            { key: rIdx },
            row.map((cell, cIdx) =>
              h('td', { key: cIdx, style: cell.align ? { textAlign: cell.align } : undefined }, renderInline(cell.tokens)),
            ),
          ),
        ),
      ),
    ),
  )
}

function renderBlockToken(token: MarkedToken, key: number, lineAnchor?: number, highlightLine?: number | null): unknown {
  const isHighlighted = Boolean(lineAnchor && highlightLine === lineAnchor)
  const headingProps =
    token.type === 'heading' && lineAnchor
      ? {
          key,
          id: `cr-doc-line-${lineAnchor}`,
          'data-cr-heading-line': String(lineAnchor),
          className: isHighlighted ? 'cr-md-heading-highlight' : undefined,
        }
      : { key }

  switch (token.type) {
    case 'heading':
      return h(`h${token.depth}`, headingProps, renderInline(token.tokens))
    case 'paragraph':
      return h('p', { key }, renderInline(token.tokens))
    case 'blockquote':
      return h('blockquote', { key }, token.tokens.map((t, i) => renderBlockToken(t as MarkedToken, i)))
    case 'list':
      return h(
        token.ordered ? 'ol' : 'ul',
        { key, start: token.ordered ? token.start : undefined },
        token.items.map((item, i) =>
          h(
            'li',
            { key: i },
            item.task ? h('input', { type: 'checkbox', checked: Boolean(item.checked), disabled: true }) : null,
            item.tokens.map((t, j) => {
              const mt = t as MarkedToken
              if (mt.type === 'text') return h(Fragment, { key: j }, mt.tokens ? renderInline(mt.tokens) : decodeEntities(mt.text))
              return renderBlockToken(mt, j)
            }),
          ),
        ),
      )
    case 'table':
      return renderTable(token, key)
    case 'code':
      return h('pre', { key }, h('code', null, token.text))
    case 'html':
      return h('pre', { key }, h('code', null, token.text))
    case 'hr':
      return h('hr', { key })
    case 'def':
    case 'space':
      return null
    default:
      return null
  }
}

interface MarkdownDocument {
  readonly blocks: readonly { readonly token: MarkedToken; readonly startLine?: number }[]
  readonly headings: readonly { readonly heading: string; readonly level: number; readonly line: number }[]
}

export function parseSafeMarkdown(source: string, anchorHeadings: boolean): MarkdownDocument | null {
  try {
    const normalized = source.replace(/\r\n?/g, '\n')
    const tokens = lexer(normalized, { gfm: true })
    const blocks: Array<MarkdownDocument['blocks'][number]> = []
    const headings: Array<MarkdownDocument['headings'][number]> = []
    let offset = 0
    let lineNumber = 1
    for (const raw of tokens) {
      const token = raw as MarkedToken
      let startLine: number | undefined
      if (anchorHeadings) {
        const start = normalized.indexOf(token.raw, offset)
        if (start !== -1) {
          startLine = lineNumber + (normalized.slice(offset, start).match(/\n/g)?.length ?? 0)
          offset = start + token.raw.length
          lineNumber = startLine + (token.raw.match(/\n/g)?.length ?? 0)
          if (token.type === 'heading' && token.text.trim()) {
            headings.push({ heading: token.text, level: token.depth, line: startLine })
          }
        }
      }
      if (token.type !== 'def' && token.type !== 'space') blocks.push({ token, startLine })
    }
    return { blocks, headings }
  } catch {
    return null
  }
}

export function SafeMarkdownView({
  source,
  className,
  anchorHeadings = false,
  highlightLine = null,
  parsed,
}: {
  readonly source: string
  readonly className?: string
  readonly anchorHeadings?: boolean
  readonly highlightLine?: number | null
  readonly parsed?: MarkdownDocument
}) {
  const document = React.useMemo(() => parsed ?? parseSafeMarkdown(source, anchorHeadings), [parsed, source, anchorHeadings])

  if (!document) {
    return h('pre', { className: `cr-md-fallback${className ? ` ${className}` : ''}` }, source)
  }

  return h(
    'div',
    { className: `cr-md-body${className ? ` ${className}` : ''}` },
    document.blocks.map(({ token, startLine }, idx) =>
      renderBlockToken(token, idx, startLine, highlightLine),
    ),
  )
}
