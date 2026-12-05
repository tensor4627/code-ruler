import type { ReviewReplacementDto } from './api.ts'
import { React } from './runtime.ts'

const REVEAL_HIGHLIGHT = 'cr-review-reveal'

interface RevealPart {
  readonly element: HTMLElement
  readonly first: number
  readonly last: number
}

function replacementParts(root: HTMLElement, edit: ReviewReplacementDto, end: number): RevealPart[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.cr-review-selectable[data-cr-review-side="new"]')).flatMap((element) => {
    if (element.dataset.crReviewPath !== edit.filePath) return []
    const start = Number(element.dataset.crReviewStart)
    const finish = Number(element.dataset.crReviewEnd)
    if (finish <= edit.startOffset || start >= end) return []
    const map = element.dataset.crReviewMap?.split(',').map(Number)
    let first = Math.max(0, edit.startOffset - start)
    let last = Math.min(finish, end) - start
    if (map) {
      first = map.findIndex((offset, index) => index % 2 === 1 && offset > edit.startOffset) >> 1
      const after = map.findIndex((offset, index) => index % 2 === 0 && offset >= end)
      last = after < 0 ? map.length / 2 : after / 2
    }
    return first >= 0 && last > first ? [{ element, first, last }] : []
  })
}

function trailingUnits(parts: readonly RevealPart[]) {
  const position = parts.at(-1)?.element.closest<HTMLElement>('.cr-markdown-preview-block, tr')
  if (!position) return []
  const tail: HTMLElement[] = []
  for (let element = position.nextElementSibling; element instanceof HTMLElement && tail.length < 22; element = element.nextElementSibling) {
    tail.push(element)
  }
  return tail
}

function selectTextOffsets(element: HTMLElement, start: number, end: number): Range | null {
  const document = element.ownerDocument
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let offset = 0
  let foundStart = false
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    const next = offset + text.length
    if (!foundStart && start < next) {
      range.setStart(text, start - offset)
      foundStart = true
    }
    if (foundStart && end <= next) {
      range.setEnd(text, end - offset)
      return range
    }
    offset = next
  }
  return null
}

export function useReviewReplacementMotion(
  root: { current: HTMLElement | null },
  replacement: ReviewReplacementDto | null,
) {
  const previous = React.useRef<{ readonly tailTop: number | undefined } | null>(null)
  const capture = React.useCallback((edit: ReviewReplacementDto) => {
    if (!root.current) return
    const parts = replacementParts(root.current, edit, Math.max(edit.endOffset, edit.startOffset + 1))
    previous.current = { tailTop: trailingUnits(parts)[0]?.getBoundingClientRect().top }
  }, [root])

  React.useLayoutEffect(() => {
    const snapshot = previous.current
    previous.current = null
    if (!replacement || !snapshot || !root.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const parts = replacementParts(root.current, replacement, replacement.startOffset + Math.max(1, replacement.text.length))
    if (!parts.length) return
    const tail = trailingUnits(parts)
    const tailTop = tail[0]?.getBoundingClientRect().top
    const delta = snapshot.tailTop == null || tailTop == null ? 0 : snapshot.tailTop - tailTop
    const duration = Math.min(850, Math.max(250, replacement.text.length * 4))
    const motion = Math.abs(delta) >= 2 && Math.abs(delta) < window.innerHeight
      ? tail.map((element) => element.animate([
          { transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' },
        ], { duration, easing: 'cubic-bezier(.2,.75,.3,1)' }))
      : []
    if (replacement.text.length === 0) return () => motion.forEach((animation) => animation.cancel())

    const highlights = CSS.highlights
    if (!highlights || typeof Highlight !== 'function') return () => motion.forEach((animation) => animation.cancel())

    const mask = new Highlight()
    const ranges = parts.map((part) => ({ part, range: selectTextOffsets(part.element, part.first, part.last) }))
    for (const { range } of ranges) if (range) mask.add(range)
    highlights.set(REVEAL_HIGHLIGHT, mask)
    let frame: number
    let startTime: number | undefined
    const length = ranges.reduce((total, { part }) => total + part.last - part.first, 0)
    const reveal = (now: number) => {
      startTime ??= now
      const fraction = Math.min(1, (now - startTime) / duration)
      let visible = Math.round(length * fraction)
      mask.clear()
      for (const { part, range } of ranges) {
        const size = part.last - part.first
        if (range && visible < size) {
          const remainder = visible > 0 ? selectTextOffsets(part.element, part.first + visible, part.last) : range
          if (remainder) mask.add(remainder)
        }
        visible -= size
      }
      if (fraction < 1) frame = requestAnimationFrame(reveal)
      else if (highlights.get(REVEAL_HIGHLIGHT) === mask) highlights.delete(REVEAL_HIGHLIGHT)
    }
    frame = requestAnimationFrame(reveal)

    return () => {
      cancelAnimationFrame(frame)
      motion.forEach((animation) => animation.cancel())
      if (highlights.get(REVEAL_HIGHLIGHT) === mask) highlights.delete(REVEAL_HIGHLIGHT)
    }
  }, [replacement, root])

  return capture
}
