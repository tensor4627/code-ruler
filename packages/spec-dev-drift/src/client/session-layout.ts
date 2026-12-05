import { CodeRulerArchivesView, type ArchivesViewProps } from './archives-view.ts'
import { CodeRulerReviewView, type ReviewViewProps } from './review-view.ts'
import { h, React } from './runtime.ts'

const reviewFrameTimers = new WeakMap<HTMLElement, number>()

export function CodeRulerReviewSessionView(props: ReviewViewProps) {
  const [view, setView] = React.useState<HTMLElement | null>(null)
  React.useEffect(() => {
    const frame = view?.closest<HTMLElement>(':has(> [data-rightbar-col])')
    if (!frame) return

    window.clearTimeout(reviewFrameTimers.get(frame))
    reviewFrameTimers.delete(frame)
    frame.setAttribute('data-cr-review-motion', '')
    return () => {
      // Leave the grid transition enabled until the native sidebar tracks reopen.
      reviewFrameTimers.set(frame, window.setTimeout(() => {
        frame.removeAttribute('data-cr-review-motion')
        reviewFrameTimers.delete(frame)
      }, 600))
    }
  }, [view])

  return h('div', { ref: setView, 'data-cr-session-view': 'review' }, h(CodeRulerReviewView, { ...props, key: props.sessionId }))
}

export function CodeRulerArchivesSessionView(props: ArchivesViewProps) {
  return h('div', { 'data-cr-session-view': 'archives' }, h(CodeRulerArchivesView, { ...props }))
}

interface ComposerDisclosureProps {
  readonly session?: { readonly running?: unknown }
}

export function CodeRulerComposerDisclosure({ session }: ComposerDisclosureProps) {
  const [expanded, setExpanded] = React.useState(false)
  const [button, setButton] = React.useState<HTMLButtonElement | null>(null)
  const focusEditor = React.useRef(false)
  const touched = React.useRef(false)
  const pinned = React.useRef(false)

  React.useEffect(() => {
    if (!expanded || !focusEditor.current) return
    focusEditor.current = false
    button?.closest('[data-composer-seat]')
      ?.querySelector<HTMLElement>('[data-composer-card] [contenteditable="true"]')?.focus({ preventScroll: true })
  }, [button, expanded])

  React.useEffect(() => {
    if (!button) return
    const seat = button.closest('[data-composer-seat]')
    if (!seat) return

    const pickerOpen = () => Boolean(seat.querySelector('[data-composer-card] [aria-expanded="true"]'))
    let closeTimer: number | undefined
    const collapse = () => {
      if (closeTimer !== undefined || pinned.current) return
      closeTimer = window.setTimeout(() => {
        closeTimer = undefined
        // The native picker can be open in a portal outside the seat.
        if (!seat.matches(':hover') && !pickerOpen()) {
          setExpanded(false)
        }
      }, 130)
    }
    const enter = (event: Event) => {
      if ((event as PointerEvent).pointerType !== 'mouse' || !seat.parentElement?.querySelector('[data-cr-session-view]')) return
      window.clearTimeout(closeTimer)
      closeTimer = undefined
      pinned.current = false
      setExpanded(true)
    }
    const leave = (event: Event) => {
      if ((event as PointerEvent).pointerType === 'mouse') collapse()
    }
    const blur = (event: Event) => {
      const next = (event as FocusEvent).relatedTarget
      if (!(next instanceof Node) || !seat.contains(next)) collapse()
    }
    const escape = (event: Event) => {
      if ((event as KeyboardEvent).key !== 'Escape' || button.dataset.crComposerDisclosure !== 'expanded' || pickerOpen()) return
      event.stopPropagation()
      pinned.current = false
      setExpanded(false)
      window.requestAnimationFrame(() => button.focus({ preventScroll: true }))
    }
    const tapOutside = (event: PointerEvent) => {
      if (!pinned.current || pickerOpen() || (event.target instanceof Node && seat.contains(event.target))) return
      pinned.current = false
      setExpanded(false)
    }
    const pickerObserver = new MutationObserver(() => {
      if (button.dataset.crComposerDisclosure === 'expanded' && !pickerOpen() && !seat.matches(':hover') && !seat.matches(':focus-within')) collapse()
    })

    seat.addEventListener('pointerenter', enter)
    seat.addEventListener('pointerleave', leave)
    seat.addEventListener('focusout', blur)
    seat.addEventListener('keydown', escape)
    button.ownerDocument.addEventListener('pointerdown', tapOutside)
    pickerObserver.observe(seat, { attributeFilter: ['aria-expanded'], subtree: true })
    return () => {
      window.clearTimeout(closeTimer)
      seat.removeEventListener('pointerenter', enter)
      seat.removeEventListener('pointerleave', leave)
      seat.removeEventListener('focusout', blur)
      seat.removeEventListener('keydown', escape)
      button.ownerDocument.removeEventListener('pointerdown', tapOutside)
      pickerObserver.disconnect()
    }
  }, [button])

  return h(
    'button',
    {
      type: 'button',
      ref: setButton,
      className: 'cr-composer-disclosure',
      'data-cr-composer-disclosure': expanded ? 'expanded' : 'collapsed',
      'aria-expanded': expanded,
      'aria-label': expanded ? '收起会话输入框' : session?.running ? '展开会话输入框 · 生成中' : '展开会话输入框',
      onPointerDown: (event: PointerEvent) => { touched.current = event.pointerType === 'touch' || event.pointerType === 'pen' },
      onClick: (event: { readonly detail: number }) => {
        pinned.current = !expanded && event.detail !== 0 && touched.current
        touched.current = false
        focusEditor.current = !expanded && event.detail === 0
        setExpanded(!expanded)
      },
    },
    h('span', { className: 'cr-composer-chevron', 'aria-hidden': true }),
  )
}
