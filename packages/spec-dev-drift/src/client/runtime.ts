import * as ReactModule from 'react'

export const React = ReactModule
export const h = ReactModule.createElement
export const Fragment = ReactModule.Fragment

export interface SlotRegistrationOptions {
  readonly name: string
  readonly id?: string
  readonly key?: string
  readonly order?: number
  readonly label?: string | (() => string)
  readonly inject?: (...args: any[]) => Record<string, unknown>
}

export interface ClientSlotsService {
  inject(slotName: string, factory: () => (() => void) | void): () => void
  register(
    options: SlotRegistrationOptions,
    component: (props: any) => any,
  ): () => void
}

export interface ClientSessionBinding {
  readonly session?: {
    readonly id?: string
    readonly header?: {
      readonly id?: string
      readonly cwd?: string
    }
  }
}

export interface ClientSessionsService {
  binding?(sessionId: string): ClientSessionBinding | undefined
  readonly list?: {
    getSnapshot(): { readonly byId: Readonly<Record<string, { readonly cwd?: string }>> }
  }
  scope?(sessionId: string): {
    get?<T = unknown>(serviceName: string): T | undefined
  } | undefined
}

export interface ClientConversationService {
  send?(text: string): Promise<void>
}

export interface ClientContext {
  readonly slots: ClientSlotsService
  readonly sessions?: ClientSessionsService
  readonly layout?: {
    selectPanel?(panelId: string): void
  }
  readonly effect?: (callback: () => void | (() => void), label?: string) => () => void
  readonly get?: <T = unknown>(name: string) => T | undefined
}

export function formatTokenCount(n: number | undefined | null): string {
  const val = typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`
  if (val >= 10_000) return `${(val / 1_000).toFixed(1)}K`
  return val.toLocaleString('en-US')
}

export function formatIsoShort(iso: string | null | undefined): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return iso
  const d = new Date(t)
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const plat = nav.userAgentData?.platform || navigator.platform || navigator.userAgent || ''
  return /mac|iphone|ipad|ipod/i.test(plat)
}

export function primaryModifierLabel(): string {
  return isMacPlatform() ? '⌘' : 'Ctrl'
}

export function isPrimarySubmitShortcut(e: {
  readonly key?: string
  readonly metaKey?: boolean
  readonly ctrlKey?: boolean
}): boolean {
  if (e.key !== 'Enter') return false
  return isMacPlatform() ? Boolean(e.metaKey) : Boolean(e.ctrlKey || e.metaKey)
}
