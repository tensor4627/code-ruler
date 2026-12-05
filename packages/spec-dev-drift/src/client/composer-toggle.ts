import {
  fetchPendingReviews,
  getSharedStateSnapshot,
  mutateSharedState,
  subscribeSharedState,
  type ModelOverrideDto,
} from './api.ts'
import { h, React } from './runtime.ts'

function summarizeRoute(label: string, ov: ModelOverrideDto | undefined): string {
  if (!ov || ov.mode === 'inherit' || !ov.provider || !ov.model) return `${label}:继承`
  return `${label}:${ov.provider}/${ov.model}`
}

function ShieldIcon() {
  return h(
    'svg',
    {
      width: 14,
      height: 14,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    h('path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }),
    h('path', { d: 'm9 12 2 2 4-4' }),
  )
}

export function CodeRulerComposerToggle({ sessionId }: { readonly sessionId?: string }) {
  const [snap, setSnap] = React.useState(getSharedStateSnapshot)
  const [busy, setBusy] = React.useState(false)
  const [pending, setPending] = React.useState<{ readonly sessionId: string; readonly count: number } | null>(null)

  React.useEffect(() => {
    setSnap(getSharedStateSnapshot())
    return subscribeSharedState(() => {
      setSnap(getSharedStateSnapshot())
    })
  }, [])

  React.useEffect(() => {
    if (!sessionId) return
    const abort = new AbortController()
    let loading = false
    const refresh = async () => {
      if (loading || document.visibilityState === 'hidden') return
      loading = true
      try {
        const { count } = await fetchPendingReviews(sessionId, abort.signal)
        if (!abort.signal.aborted) {
          setPending((previous) => previous?.sessionId === sessionId && previous.count === count
            ? previous
            : { sessionId, count })
        }
      } catch {
        // Keep the last known count when the host is temporarily unavailable.
      } finally {
        loading = false
      }
    }
    const timer = window.setInterval(() => void refresh(), 2000)
    document.addEventListener('visibilitychange', refresh)
    void refresh()
    return () => {
      abort.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [sessionId])

  const enabled = snap.state?.preferences.autoDispatchEnabled ?? false
  const pendingCount = pending && pending.sessionId === sessionId ? pending.count : 0
  const roles = snap.state?.roles
  const summaryTitle = roles
    ? [
        `CodeRuler 自动派发（点击切换${enabled ? '关闭' : '开启'}）`,
        `${summarizeRoute('Spec', roles.spec.primary)} | ${summarizeRoute('Dev', roles.dev.primary)} | ${summarizeRoute('Drift', roles.drift.primary)}`,
      ].join('\n')
    : 'CodeRuler 自动派发（启用后主代理按任务自动派发 Spec / Dev / Drift 子代理）'

  const handleToggle = () => {
    if (busy) return
    setBusy(true)
    void mutateSharedState({
      preferences: { autoDispatchEnabled: !enabled },
    }).finally(() => {
      setBusy(false)
    })
  }

  return h(
    'button',
    {
      type: 'button',
      className: `cr-composer-pill${enabled ? ' is-on' : ''}${pendingCount > 0 ? ' is-pending' : ''}`,
      title: pendingCount > 0 ? `当前会话有 ${pendingCount} 项待审阅。\n${summaryTitle}` : summaryTitle,
      disabled: busy,
      'aria-pressed': enabled,
      onClick: handleToggle,
    },
    h(ShieldIcon, null),
    h('span', null, 'CodeRuler'),
    h('span', { className: 'cr-dot' }),
    h('span', { 'aria-live': 'polite' }, pendingCount > 0 ? '待审阅' : enabled ? '自动派发' : '手动'),
  )
}
