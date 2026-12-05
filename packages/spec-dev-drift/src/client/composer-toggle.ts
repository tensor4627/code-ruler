import {
  fetchPendingReviews,
  getSharedStateSnapshot,
  mutateSharedState,
  subscribeSharedState,
  type ModelOverrideDto,
} from './api.ts'
import { ShieldIcon } from './icons.ts'
import { h, React } from './runtime.ts'

function summarizeRoute(label: string, ov: ModelOverrideDto | undefined): string {
  if (!ov || ov.mode === 'inherit' || !ov.provider || !ov.model) return `${label}: 跟随主模型`
  return `${label}: ${ov.provider}/${ov.model}`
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
          setPending((previous) =>
            previous?.sessionId === sessionId && previous.count === count
              ? previous
              : { sessionId, count },
          )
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
        `CodeRuler 自动分工：${enabled ? '已开启' : '已关闭'}（点击切换）`,
        `${summarizeRoute('Spec', roles.spec.primary)} · ${summarizeRoute('Dev', roles.dev.primary)} · ${summarizeRoute('Drift', roles.drift.primary)}`,
      ].join('\n')
    : `CodeRuler 自动分工：${enabled ? '已开启' : '已关闭'}（点击切换）`

  const handleToggle = () => {
    if (busy) return
    setBusy(true)
    void mutateSharedState({
      preferences: { autoDispatchEnabled: !enabled },
    }).finally(() => {
      setBusy(false)
    })
  }

  const statusLabel = pendingCount > 0 ? `${pendingCount} 待审` : enabled ? '自动' : '手动'

  return h(
    'button',
    {
      type: 'button',
      className: `cr-composer-pill${enabled ? ' is-on' : ''}${pendingCount > 0 ? ' is-pending' : ''}`,
      title: pendingCount > 0 ? `当前会话有 ${pendingCount} 项待审阅\n${summaryTitle}` : summaryTitle,
      disabled: busy,
      'aria-pressed': enabled,
      onClick: handleToggle,
    },
    h(ShieldIcon, { size: 14 }),
    h('span', null, 'CodeRuler'),
    h('span', { className: 'cr-dot', 'aria-hidden': 'true' }),
    h('span', { className: pendingCount > 0 ? 'cr-composer-pill-count' : undefined, 'aria-live': 'polite' }, statusLabel),
  )
}
