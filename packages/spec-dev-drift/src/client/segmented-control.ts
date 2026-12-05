import { h, React } from './runtime.ts'

export interface SegmentedOption<T extends string> {
  readonly value: T
  readonly label: string
}

export interface SegmentedControlProps<T extends string> {
  readonly label: string
  readonly options: readonly SegmentedOption<T>[]
  readonly value: T
  readonly onChange: (next: T) => void
  readonly className?: string
  readonly size?: 'sm' | 'md'
}

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
  size = 'md',
}: SegmentedControlProps<T>) {
  const containerRef = React.useRef<HTMLDivElement | null>(null)
  const buttonRefs = React.useRef<Record<string, HTMLButtonElement | null>>({})
  const [indicator, setIndicator] = React.useState<{ readonly left: number; readonly width: number } | null>(null)

  const measure = React.useCallback(() => {
    const activeEl = buttonRefs.current[value]
    if (!activeEl || activeEl.offsetWidth === 0) return
    setIndicator((prev) =>
      prev && prev.left === activeEl.offsetLeft && prev.width === activeEl.offsetWidth
        ? prev
        : { left: activeEl.offsetLeft, width: activeEl.offsetWidth },
    )
  }, [value])

  React.useLayoutEffect(() => {
    measure()
  }, [measure, options.length])

  React.useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    return () => ro.disconnect()
  }, [measure])

  const handleKeyDown = (event: KeyboardEvent, index: number) => {
    let nextIndex = -1
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % options.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + options.length) % options.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = options.length - 1
    if (nextIndex < 0) return
    event.preventDefault()
    const nextOption = options[nextIndex]
    if (!nextOption) return
    onChange(nextOption.value)
    buttonRefs.current[nextOption.value]?.focus({ preventScroll: true })
  }

  return h(
    'div',
    {
      ref: containerRef,
      className: `cr-tabs cr-segmented${size === 'sm' ? ' is-sm' : ''}${className ? ` ${className}` : ''}`,
      role: 'tablist',
      'aria-label': label,
    },
    indicator &&
      h('span', {
        className: 'cr-segmented-indicator',
        'aria-hidden': true,
        style: {
          width: `${indicator.width}px`,
          transform: `translateX(${indicator.left}px)`,
        },
      }),
    options.map((opt, index) => {
      const active = opt.value === value
      return h(
        'button',
        {
          key: opt.value,
          ref: (node: HTMLButtonElement | null) => {
            buttonRefs.current[opt.value] = node
          },
          type: 'button',
          role: 'tab',
          'aria-selected': active,
          tabIndex: active ? 0 : -1,
          className: `cr-tab${active ? ' is-active' : ''}`,
          onClick: () => onChange(opt.value),
          onKeyDown: (e: KeyboardEvent) => handleKeyDown(e, index),
        },
        opt.label,
      )
    }),
  )
}
