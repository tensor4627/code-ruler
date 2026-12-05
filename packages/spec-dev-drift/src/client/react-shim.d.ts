declare module 'react' {
  export const Fragment: unique symbol
  export function createElement(
    type: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ): any
  export function useState<T>(
    initial: T | (() => T),
  ): [T, (next: T | ((prev: T) => T)) => void]
  export function useEffect(
    effect: () => void | (() => void),
    deps?: readonly unknown[],
  ): void
  export function useLayoutEffect(
    effect: () => void | (() => void),
    deps?: readonly unknown[],
  ): void
  export function useMemo<T>(factory: () => T, deps: readonly unknown[]): T
  export function useRef<T>(initial: T): { current: T }
  export function useCallback<T extends (...args: any[]) => any>(
    fn: T,
    deps: readonly unknown[],
  ): T
}
