import {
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

export function CodeRulerComposerToggle() {
  const [snap, setSnap] = React.useState(getSharedStateSnapshot)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    setSnap(getSharedStateSnapshot())
    return subscribeSharedState(() => {
      setSnap(getSharedStateSnapshot())
    })
  }, [])

  const enabled = snap.state?.preferences.autoDispatchEnabled ?? false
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
      className: `cr-composer-pill${enabled ? ' is-on' : ''}`,
      title: summaryTitle,
      disabled: busy,
      'aria-pressed': enabled,
      onClick: handleToggle,
    },
    h(ShieldIcon, null),
    h('span', null, 'CodeRuler'),
    h('span', { className: 'cr-dot' }),
    h('span', null, enabled ? '自动派发' : '手动'),
  )
}
