import { h } from './runtime.ts'

export interface IconProps {
  readonly size?: number
  readonly className?: string
}

function svg(size: number, className: string | undefined, ...children: any[]) {
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.8,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
      ...(className ? { className } : {}),
    },
    ...children,
  )
}

export function ShieldIcon({ size = 14, className }: IconProps = {}) {
  return svg(
    size,
    className,
    h('path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }),
    h('path', { d: 'm9 12 2 2 4-4' }),
  )
}

export function LockIcon({ size = 12, className }: IconProps = {}) {
  return svg(
    size,
    className,
    h('rect', { x: 4, y: 11, width: 16, height: 10, rx: 2 }),
    h('path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' }),
  )
}

export function MessageIcon({ size = 13, className }: IconProps = {}) {
  return svg(
    size,
    className,
    h('path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' }),
  )
}

export function SparklesIcon({ size = 13, className }: IconProps = {}) {
  return svg(
    size,
    className,
    h('path', { d: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z' }),
    h('path', { d: 'M19 3v4M17 5h4' }),
  )
}

export function EditIcon({ size = 13, className }: IconProps = {}) {
  return svg(
    size,
    className,
    h('path', { d: 'M12 20h9' }),
    h('path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z' }),
  )
}

export function CheckIcon({ size = 12, className }: IconProps = {}) {
  return svg(size, className, h('path', { d: 'M20 6 9 17l-5-5' }))
}

export function XIcon({ size = 12, className }: IconProps = {}) {
  return svg(size, className, h('path', { d: 'M18 6 6 18M6 6l12 12' }))
}

export function PlusIcon({ size = 13, className }: IconProps = {}) {
  return svg(size, className, h('path', { d: 'M12 5v14M5 12h14' }))
}

export function ChevronDownIcon({ size = 13, className }: IconProps = {}) {
  return svg(size, className, h('path', { d: 'm6 9 6 6 6-6' }))
}

export function ChevronRightIcon({ size = 13, className }: IconProps = {}) {
  return svg(size, className, h('path', { d: 'm9 18 6-6-6-6' }))
}

export function SearchIcon({ size = 13, className }: IconProps = {}) {
  return svg(
    size,
    className,
    h('circle', { cx: 11, cy: 11, r: 7 }),
    h('path', { d: 'm20 20-3.5-3.5' }),
  )
}

export function ListTreeIcon({ size = 13, className }: IconProps = {}) {
  return svg(
    size,
    className,
    h('path', { d: 'M4 6h16M4 12h12M4 18h8' }),
  )
}
