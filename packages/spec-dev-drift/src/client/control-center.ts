import {
  clearUsageAnalytics,
  fetchUsageAnalytics,
  getSharedStateSnapshot,
  mutateSharedState,
  refreshSharedState,
  resolveClientSelectedSessionId,
  subscribeSharedState,
  type AnalyticsSummaryDto,
  type CatalogModelDto,
  type CatalogProviderDto,
  type ControlPlaneStateDto,
  type ModelOverrideDto,
} from './api.ts'
import { CodeRulerArchivesView } from './archives-view.ts'
import { CodeRulerReviewView } from './review-view.ts'
import { formatIsoShort, formatTokenCount, Fragment, h, React, type ClientContext } from './runtime.ts'

export function CodeRulerSidebarIcon(props: { readonly size?: number }) {
  const size = props?.size ?? 16
  return h(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.9,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    h('path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }),
    h('path', { d: 'M8.5 12.5 11 15l4.5-5' }),
  )
}

const ROLE_META: ReadonlyArray<{
  readonly id: 'spec' | 'dev' | 'drift'
  readonly title: string
  readonly desc: string
  readonly allowHelper: boolean
}> = [
  {
    id: 'spec',
    title: 'Spec · 规范起草与审阅',
    desc: '负责编写与修订正式规范、契约文档与提案差异（sdd_propose / sdd_revise），不可越权应用改动。',
    allowHelper: true,
  },
  {
    id: 'dev',
    title: 'Dev · 代码实施与验证',
    desc: '负责依据已批准规范实施代码修复并执行针对性验证；允许拆分独立模块给下级子代理并行推进。',
    allowHelper: true,
  },
  {
    id: 'drift',
    title: 'Drift · 独立只读审计',
    desc: '强制在只读隔离预设（sdd-drift-readonly）下核验代码、规范与判例证据，禁止派生下级代理或写文件。',
    allowHelper: false,
  },
]

const AUDIT_TRIGGERS: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: 'spec-meaning-change', label: '规范语义变更 (spec-meaning-change)' },
  { id: 'spec-scope-change', label: '规范范围变更 (spec-scope-change)' },
  { id: 'permission-change', label: '权限/安全边界变更 (permission-change)' },
]

function ModelOverrideSelector(props: {
  readonly label: string
  readonly hint: string
  readonly value: ModelOverrideDto
  readonly providers: readonly CatalogProviderDto[]
  readonly disabled?: boolean
  readonly onChange: (next: ModelOverrideDto) => void
}) {
  const { label, hint, value, providers, disabled, onChange } = props
  const selectedProvider = providers.find((p) => p.id === value.provider)
  const models = selectedProvider?.models ?? []
  const selectedModel = models.find((m) => m.id === value.model)
  const efforts = selectedModel?.efforts ?? []

  const selectModel = (provider: CatalogProviderDto | undefined, model: CatalogModelDto | undefined) => {
    if (!provider || !model) return
    onChange({
      mode: 'explicit',
      provider: provider.id,
      model: model.id,
      ...(model.defaultEffort ? { reasoningEffort: model.defaultEffort } : {}),
    })
  }

  return h(
    'div',
    { className: 'cr-model-field' },
    h(
      'label',
      { className: 'cr-model-control' },
      h('strong', null, label),
      h('span', { className: 'cr-muted' }, hint),
      h(
        'select',
        {
          className: 'cr-select',
          'aria-label': label,
          disabled: Boolean(disabled),
          value: value.mode,
          onChange: (e: any) => {
            if (e.target.value === 'inherit') {
              onChange({ mode: 'inherit' })
              return
            }
            const provider = selectedProvider ?? providers[0]
            selectModel(provider, selectedModel ?? provider?.models[0])
          },
        },
        h('option', { value: 'inherit' }, '跟随主模型继承'),
        h(
          'option',
          { value: 'explicit', disabled: providers.length === 0 },
          providers.length === 0 ? '指定专用模型（暂无可用模型）' : '指定专用模型',
        ),
      ),
    ),
    value.mode === 'explicit' &&
      h(
        'div',
        { className: 'cr-model-details' },
        h(
          'label',
          { className: 'cr-model-control' },
          h('span', { className: 'cr-muted' }, '提供方'),
          h(
            'select',
            {
              className: 'cr-select',
              title: selectedProvider?.name ?? value.provider,
              disabled: Boolean(disabled),
              value: value.provider ?? '',
              onChange: (e: any) => {
                const provider = providers.find((item) => item.id === e.target.value)
                selectModel(provider, provider?.models[0])
              },
            },
            !selectedProvider && h(
              'option',
              { value: value.provider ?? '', disabled: true },
              value.provider ? `${value.provider}（不可用）` : '选择提供方',
            ),
            providers.map((p) =>
              h('option', { key: p.id, value: p.id }, `${p.name} (${p.models.length})`),
            ),
          ),
        ),
        h(
          'label',
          { className: 'cr-model-control' },
          h('span', { className: 'cr-muted' }, '模型'),
          h(
            'select',
            {
              className: 'cr-select',
              title: selectedModel?.name || value.model,
              disabled: Boolean(disabled) || models.length === 0,
              value: value.model ?? '',
              onChange: (e: any) => selectModel(selectedProvider, models.find((item) => item.id === e.target.value)),
            },
            !selectedModel && h(
              'option',
              { value: value.model ?? '', disabled: true },
              value.model ? `${value.model}（不可用）` : '选择模型',
            ),
            models.map((m) => h('option', { key: m.id, value: m.id }, m.name || m.id)),
          ),
        ),
        efforts.length > 0 &&
          h(
            'label',
            { className: 'cr-model-control cr-model-effort' },
            h('span', { className: 'cr-muted' }, '推理档位'),
            h(
              'select',
              {
                className: 'cr-select',
                disabled: Boolean(disabled),
                value: value.reasoningEffort ?? selectedModel?.defaultEffort ?? '',
                onChange: (e: any) =>
                  onChange({
                    mode: 'explicit',
                    provider: value.provider ?? selectedProvider?.id,
                    model: value.model ?? selectedModel?.id,
                    ...(e.target.value ? { reasoningEffort: e.target.value } : {}),
                  }),
              },
              h('option', { value: '' }, '默认'),
              efforts.map((eff) => h('option', { key: eff, value: eff }, eff)),
            ),
          ),
      ),
  )
}

function RoleConfigSection(props: {
  readonly state: ControlPlaneStateDto
  readonly saving: boolean
  readonly compact?: boolean
  readonly onSave: (payload: Record<string, unknown>) => Promise<void>
}) {
  const { state, saving, compact, onSave } = props
  const { preferences, roles, catalog } = state
  const availableProviders = catalog.providers.filter((provider) => provider.models.length > 0)

  const toggleAudit = (trigger: string) => {
    const exists = preferences.auditOn.includes(trigger)
    const next = exists
      ? preferences.auditOn.filter((x) => x !== trigger)
      : [...preferences.auditOn, trigger]
    void onSave({ preferences: { auditOn: next } })
  }

  return h(
    Fragment,
    null,
    h(
      'div',
      { className: 'cr-card' },
      h(
        'div',
        { className: 'cr-card-title' },
        h('span', null, '全局协作开关与调度策略'),
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn cr-btn-xs',
            disabled: saving,
            onClick: () => void onSave({ reset: true }),
          },
          '恢复默认设置',
        ),
      ),
      h(
        'div',
        { className: 'cr-field-row' },
        h(
          'div',
          { className: 'cr-label-col' },
          h('strong', null, '自动角色派发 (Auto-Dispatch)'),
          h('span', { className: 'cr-muted' }, '启用后，主 Agent 根据任务性质自动通过 sdd_dispatch 委派 Spec / Dev / Drift。'),
        ),
        h(
          'label',
          { className: 'cr-switch' },
          h('input', {
            type: 'checkbox',
            className: 'cr-switch-input',
            checked: preferences.autoDispatchEnabled,
            disabled: saving,
            onChange: () =>
              void onSave({ preferences: { autoDispatchEnabled: !preferences.autoDispatchEnabled } }),
          }),
          h(
            'div',
            { className: `cr-switch-track${preferences.autoDispatchEnabled ? ' is-on' : ''}` },
            h('div', { className: 'cr-switch-thumb' }),
          ),
          h('span', null, preferences.autoDispatchEnabled ? '已开启' : '已关闭'),
        ),
      ),
      h(
        'div',
        { className: 'cr-field-row' },
        h(
          'div',
          { className: 'cr-label-col' },
          h('strong', null, '允许角色下级子代理 (深度 2)'),
          h('span', { className: 'cr-muted' }, '允许 Spec / Dev 一级角色把独立子模块进一步委派给自己专属的下级子代理。'),
        ),
        h(
          'label',
          { className: 'cr-switch' },
          h('input', {
            type: 'checkbox',
            className: 'cr-switch-input',
            checked: preferences.allowRoleSubagents,
            disabled: saving,
            onChange: () =>
              void onSave({ preferences: { allowRoleSubagents: !preferences.allowRoleSubagents } }),
          }),
          h(
            'div',
            { className: `cr-switch-track${preferences.allowRoleSubagents ? ' is-on' : ''}` },
            h('div', { className: 'cr-switch-thumb' }),
          ),
          h('span', null, preferences.allowRoleSubagents ? '允许' : '禁止'),
        ),
      ),
      h(
        'div',
        { className: 'cr-field-row' },
        h(
          'div',
          { className: 'cr-label-col' },
          h('strong', null, '最大并行 Dev 子代理数'),
          h('span', { className: 'cr-muted' }, '限制同时并发改码的 Dev 代理上限（1~4）。'),
        ),
        h(
          'select',
          {
            className: 'cr-select',
            disabled: saving,
            value: String(preferences.maxParallelDev),
            onChange: (e: any) =>
              void onSave({ preferences: { maxParallelDev: Number(e.target.value) } }),
          },
          [1, 2, 3, 4].map((n) => h('option', { key: n, value: String(n) }, `${n} 个并行 Dev`)),
        ),
      ),
      !compact &&
        h(
          'div',
          { className: 'cr-field-row', style: { alignItems: 'flex-start' } },
          h(
            'div',
            { className: 'cr-label-col' },
            h('strong', null, 'Drift 自动审计触发条件 (auditOn)'),
            h('span', { className: 'cr-muted' }, '出现以下高风险变更时提示主代理派发 Drift 只读核查。'),
          ),
          h(
            'div',
            { className: 'cr-audit-triggers' },
            AUDIT_TRIGGERS.map((item) =>
              h(
                'label',
                {
                  key: item.id,
                  style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' },
                },
                h('input', {
                  type: 'checkbox',
                  checked: preferences.auditOn.includes(item.id),
                  disabled: saving,
                  onChange: () => toggleAudit(item.id),
                }),
                h('span', null, item.label),
              ),
            ),
          ),
        ),
    ),
    h(
      'div',
      { className: 'cr-role-grid' },
      ROLE_META.map((role) => {
        const cfg = roles[role.id]
        return h(
          'div',
          { key: role.id, className: 'cr-card' },
          h(
            'div',
            { className: 'cr-card-title' },
            h('span', null, role.title),
            h(
              'span',
              { className: `cr-badge ${role.id === 'drift' ? 'cr-badge-amber' : 'cr-badge-blue'}` },
              role.id.toUpperCase(),
            ),
          ),
          h('p', { className: 'cr-muted', style: { margin: '0 0 10px' } }, role.desc),
          h(ModelOverrideSelector, {
            label: '默认角色模型 (一级子代理)',
            hint: '主 Agent 委派给该角色时使用的默认模型。',
            value: cfg.primary,
            providers: availableProviders,
            disabled: saving,
            onChange: (next: ModelOverrideDto) =>
              void onSave({ roles: { [role.id]: { primary: next } } }),
          }),
          role.allowHelper
            ? h(ModelOverrideSelector, {
                label: '下级子代理模型 (二级 Helper)',
                hint: '该角色再向下拆分子任务时使用（可配轻量高性价比模型）。',
                value: cfg.subagent,
                providers: availableProviders,
                disabled: saving || !preferences.allowRoleSubagents,
                onChange: (next: ModelOverrideDto) =>
                  void onSave({ roles: { [role.id]: { subagent: next } } }),
              })
            : h(
                'div',
                { className: 'cr-field-row' },
                h(
                  'div',
                  { className: 'cr-muted', style: { fontSize: '11px' } },
                  '下级子代理模型：Drift 处于只读隔离预设中，严格禁止再向下派生。',
                ),
              ),
        )
      }),
    ),
  )
}

const ROLE_COLORS: Record<'lead' | 'spec' | 'dev' | 'drift', { label: string; color: string }> = {
  lead: { label: 'Lead 主会话', color: '#64748b' },
  spec: { label: 'Spec 规范', color: '#2563eb' },
  dev: { label: 'Dev 开发', color: '#16a34a' },
  drift: { label: 'Drift 审计', color: '#d97706' },
}

function TokenAnalyticsSection() {
  const [range, setRange] = React.useState<'all' | '7d' | '24h'>('all')
  const [projectIdFilter, setProjectIdFilter] = React.useState<string>('')
  const [scopeTab, setScopeTab] = React.useState<'overview' | 'project' | 'session'>('overview')
  const [summary, setSummary] = React.useState<AnalyticsSummaryDto | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [confirmClear, setConfirmClear] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const load = React.useCallback((r: 'all' | '7d' | '24h', proj: string) => {
    setLoading(true)
    setError(null)
    void fetchUsageAnalytics(r, proj || undefined)
      .then((res) => setSummary(res))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false))
  }, [])

  React.useEffect(() => {
    load(range, projectIdFilter)
  }, [range, projectIdFilter, load])

  const handleClear = () => {
    setConfirmClear(false)
    void clearUsageAnalytics().then(() => load(range, projectIdFilter))
  }

  return h(
    Fragment,
    null,
    h(
      'div',
      { className: 'cr-card', style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' } },
      h(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
        h(
          'div',
          { className: 'cr-tabs' },
          (['all', '7d', '24h'] as const).map((r) =>
            h(
              'button',
              {
                key: r,
                type: 'button',
                className: `cr-tab${range === r ? ' is-active' : ''}`,
                onClick: () => setRange(r),
              },
              r === 'all' ? '全部时间' : r === '7d' ? '近 7 天' : '近 24 小时',
            ),
          ),
        ),
        summary &&
          summary.byProject.length > 0 &&
          h(
            'select',
            {
              className: 'cr-select',
              value: projectIdFilter,
              onChange: (e: any) => setProjectIdFilter(e.target.value),
            },
            h('option', { value: '' }, '所有项目汇总'),
            summary.byProject.map((p) =>
              h('option', { key: p.projectId, value: p.projectId }, `${p.projectName} (${formatTokenCount(p.totalTokens)})`),
            ),
          ),
      ),
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn',
            onClick: () => load(range, projectIdFilter),
          },
          loading ? '刷新中...' : '刷新统计',
        ),
        confirmClear
          ? h(
              Fragment,
              null,
              h(
                'button',
                { type: 'button', className: 'cr-btn cr-btn-danger', onClick: handleClear },
                '确认清空记录',
              ),
              h(
                'button',
                { type: 'button', className: 'cr-btn', onClick: () => setConfirmClear(false) },
                '取消',
              ),
            )
          : h(
              'button',
              { type: 'button', className: 'cr-btn', onClick: () => setConfirmClear(true) },
              '清空统计',
            ),
      ),
    ),
    error &&
      h('div', { className: 'cr-card', style: { borderColor: '#dc2626', color: '#dc2626' } }, `加载统计失败：${error}`),
    summary &&
      h(
        Fragment,
        null,
        h(
          'div',
          { className: 'cr-grid-4', style: { marginBottom: '14px' } },
          h(
            'div',
            { className: 'cr-kpi' },
            h('div', { className: 'cr-kpi-label' }, '总 Token 消耗'),
            h('div', { className: 'cr-kpi-val' }, formatTokenCount(summary.totals.totalTokens)),
            h('div', { className: 'cr-muted' }, `输入 ${formatTokenCount(summary.totals.inputTokens)} · 输出 ${formatTokenCount(summary.totals.outputTokens)}`),
          ),
          h(
            'div',
            { className: 'cr-kpi' },
            h('div', { className: 'cr-kpi-label' }, '模型调用次数'),
            h('div', { className: 'cr-kpi-val' }, String(summary.totals.calls)),
            h('div', { className: 'cr-muted' }, `推理 Token ${formatTokenCount(summary.totals.reasoningTokens)}`),
          ),
          h(
            'div',
            { className: 'cr-kpi' },
            h('div', { className: 'cr-kpi-label' }, '缓存命中率'),
            h('div', { className: 'cr-kpi-val' }, `${summary.totals.cacheHitRate}%`),
            h('div', { className: 'cr-muted' }, `命中 ${formatTokenCount(summary.totals.cacheReadTokens)}`),
          ),
          h(
            'div',
            { className: 'cr-kpi' },
            h('div', { className: 'cr-kpi-label' }, '活跃项目 / 会话'),
            h('div', { className: 'cr-kpi-val' }, `${summary.byProject.length} / ${summary.bySession.length}`),
            h('div', { className: 'cr-muted' }, `更新于 ${formatIsoShort(summary.generatedAt)}`),
          ),
        ),
        h(
          'div',
          { className: 'cr-card' },
          h(
            'div',
            { className: 'cr-card-title' },
            h('span', null, '各角色 Token 细分占比（含一级角色与二级下级子代理）'),
            h(
              'div',
              { className: 'cr-tabs' },
              h(
                'button',
                { type: 'button', className: `cr-tab${scopeTab === 'overview' ? ' is-active' : ''}`, onClick: () => setScopeTab('overview') },
                '总览与模型',
              ),
              h(
                'button',
                { type: 'button', className: `cr-tab${scopeTab === 'project' ? ' is-active' : ''}`, onClick: () => setScopeTab('project') },
                `按项目分析 (${summary.byProject.length})`,
              ),
              h(
                'button',
                { type: 'button', className: `cr-tab${scopeTab === 'session' ? ' is-active' : ''}`, onClick: () => setScopeTab('session') },
                `按会话分析 (${summary.bySession.length})`,
              ),
            ),
          ),
          h(
            'div',
            { className: 'cr-stack-bar', title: '按角色 Token 占比分布' },
            summary.byRole.map((r) =>
              r.sharePct > 0
                ? h('div', {
                    key: r.role,
                    style: {
                      width: `${r.sharePct}%`,
                      background: ROLE_COLORS[r.role].color,
                    },
                    title: `${ROLE_COLORS[r.role].label}: ${formatTokenCount(r.totalTokens)} (${r.sharePct}%)`,
                  })
                : null,
            ),
          ),
          h(
            'div',
            { className: 'cr-grid-4', style: { marginBottom: '12px' } },
            summary.byRole.map((r) =>
              h(
                'div',
                { key: r.role, className: 'cr-kpi' },
                h(
                  'div',
                  { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' } },
                  h(
                    'span',
                    { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 600 } },
                    h('span', { style: { width: '8px', height: '8px', borderRadius: '99px', background: ROLE_COLORS[r.role].color } }),
                    ROLE_COLORS[r.role].label,
                  ),
                  h('span', { className: 'cr-badge' }, `${r.sharePct}%`),
                ),
                h('div', { style: { fontSize: '16px', fontWeight: 700 } }, formatTokenCount(r.totalTokens)),
                h('div', { className: 'cr-muted', style: { fontSize: '11px' } }, `主模型 ${formatTokenCount(r.primaryTokens)} · 下级 ${formatTokenCount(r.helperTokens)}`),
                h('div', { className: 'cr-muted', style: { fontSize: '11px' } }, `调用 ${r.calls} 次${r.topModel ? ` · ${r.topModel}` : ''}`),
              ),
            ),
          ),
          scopeTab === 'overview' &&
            h(
              'table',
              { className: 'cr-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, '模型路由'),
                  h('th', null, '调用数'),
                  h('th', null, '输入'),
                  h('th', null, '缓存读'),
                  h('th', null, '输出'),
                  h('th', null, '总 Token'),
                  h('th', null, '占比'),
                ),
              ),
              h(
                'tbody',
                null,
                summary.byModel.length === 0
                  ? h('tr', null, h('td', { colSpan: 7, className: 'cr-muted' }, '暂无消耗数据，运行会话后将自动按角色记录。'))
                  : summary.byModel.map((m) =>
                      h(
                        'tr',
                        { key: `${m.provider}/${m.model}` },
                        h('td', null, `${m.provider}/${m.model}`),
                        h('td', null, String(m.calls)),
                        h('td', null, formatTokenCount(m.inputTokens)),
                        h('td', null, formatTokenCount(m.cacheReadTokens)),
                        h('td', null, formatTokenCount(m.outputTokens)),
                        h('td', null, h('strong', null, formatTokenCount(m.totalTokens))),
                        h('td', null, `${m.sharePct}%`),
                      ),
                    ),
              ),
            ),
          scopeTab === 'project' &&
            h(
              'table',
              { className: 'cr-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, '项目'),
                  h('th', null, '调用'),
                  h('th', null, 'Lead'),
                  h('th', null, 'Spec'),
                  h('th', null, 'Dev'),
                  h('th', null, 'Drift'),
                  h('th', null, '总 Token'),
                  h('th', null, '最近活跃'),
                ),
              ),
              h(
                'tbody',
                null,
                summary.byProject.length === 0
                  ? h('tr', null, h('td', { colSpan: 8, className: 'cr-muted' }, '暂无按项目统计数据。'))
                  : summary.byProject.map((p) =>
                      h(
                        'tr',
                        { key: p.projectId },
                        h('td', { title: p.projectRoot }, h('strong', null, p.projectName)),
                        h('td', null, String(p.calls)),
                        h('td', null, formatTokenCount(p.roles.lead)),
                        h('td', null, formatTokenCount(p.roles.spec)),
                        h('td', null, formatTokenCount(p.roles.dev)),
                        h('td', null, formatTokenCount(p.roles.drift)),
                        h('td', null, `${formatTokenCount(p.totalTokens)} (${p.sharePct}%)`),
                        h('td', { className: 'cr-muted' }, formatIsoShort(p.lastActiveAt)),
                      ),
                    ),
              ),
            ),
          scopeTab === 'session' &&
            h(
              'table',
              { className: 'cr-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, '根会话 ID'),
                  h('th', null, '项目'),
                  h('th', null, '角色拆分 (L/S/D/Dr)'),
                  h('th', null, '涉及模型'),
                  h('th', null, '总 Token'),
                  h('th', null, '最近活跃'),
                ),
              ),
              h(
                'tbody',
                null,
                summary.bySession.length === 0
                  ? h('tr', null, h('td', { colSpan: 6, className: 'cr-muted' }, '暂无按会话统计数据。'))
                  : summary.bySession.map((s) =>
                      h(
                        'tr',
                        { key: s.rootSessionId },
                        h('td', { style: { fontFamily: 'monospace', fontSize: '11px' } }, s.rootSessionId.slice(0, 14)),
                        h('td', { title: s.projectRoot }, s.projectName),
                        h(
                          'td',
                          { className: 'cr-muted' },
                          `${formatTokenCount(s.roles.lead)} / ${formatTokenCount(s.roles.spec)} / ${formatTokenCount(s.roles.dev)} / ${formatTokenCount(s.roles.drift)}`,
                        ),
                        h('td', { className: 'cr-muted', style: { fontSize: '11px' } }, s.models.slice(0, 2).join(', ') || '—'),
                        h('td', null, `${formatTokenCount(s.totalTokens)} (${s.sharePct}%)`),
                        h('td', { className: 'cr-muted' }, formatIsoShort(s.lastActiveAt)),
                      ),
                    ),
              ),
            ),
        ),
      ),
  )
}

const CONTROL_PAGES = [
  { value: 'config', label: '角色与模型配置' },
  { value: 'analytics', label: 'Token 消耗分析' },
  { value: 'reviews', label: '提案审阅' },
  { value: 'archives', label: '规范档案' },
] as const

type ControlPage = (typeof CONTROL_PAGES)[number]['value']

export function CodeRulerMainPage(props: { readonly ctx?: ClientContext }) {
  const [snap, setSnap] = React.useState(getSharedStateSnapshot)
  const [activeTab, setActiveTab] = React.useState<ControlPage>('config')
  const [saving, setSaving] = React.useState(false)
  const [saveNotice, setSaveNotice] = React.useState<{ readonly text: string; readonly isError: boolean } | null>(null)

  React.useEffect(() => {
    void refreshSharedState()
    return subscribeSharedState(() => setSnap(getSharedStateSnapshot()))
  }, [])

  React.useEffect(() => {
    if (!saveNotice || saveNotice.isError) return
    const timer = setTimeout(() => setSaveNotice(null), 3000)
    return () => clearTimeout(timer)
  }, [saveNotice])

  const handleSave = async (payload: Record<string, unknown>) => {
    setSaving(true)
    setSaveNotice(null)
    try {
      await mutateSharedState(payload)
      setSaveNotice({ text: '设置已保存并生效', isError: false })
    } catch (err) {
      setSaveNotice({ text: `保存失败：${err instanceof Error ? err.message : String(err)}`, isError: true })
    } finally {
      setSaving(false)
    }
  }

  const ctx = props.ctx
  const reviewBindingSessionId = ctx && activeTab === 'reviews' ? resolveClientSelectedSessionId(ctx) : undefined
  const visiblePages = ctx ? CONTROL_PAGES : CONTROL_PAGES.slice(0, 2)
  const showEmbeddedView = !!(snap.state && ctx && (activeTab === 'reviews' || activeTab === 'archives'))

  return h(
    'div',
    { className: 'cr-page' },
    h(
      'div',
      { className: 'cr-header' },
      h(
        'div',
        { className: 'cr-title-group' },
        h(CodeRulerSidebarIcon, { size: 22 }),
        h('h1', { className: 'cr-title' }, 'CodeRuler 角色协作与治理中心'),
        h('span', { className: 'cr-badge' }, `v${snap.state?.version ?? '0.2.11'}`),
        saveNotice && h('span', { className: `cr-badge ${saveNotice.isError ? 'cr-badge-red' : 'cr-badge-green'}` }, saveNotice.text),
      ),
      h(
        'select',
        {
          className: 'cr-select cr-page-select',
          'aria-label': 'CodeRuler 页面',
          value: activeTab,
          onChange: (event: { currentTarget: HTMLSelectElement }) => {
            const selected = visiblePages.find(({ value }) => value === event.currentTarget.value)
            if (selected) setActiveTab(selected.value)
          },
        },
        visiblePages.map(({ value, label }) => h('option', { key: value, value }, label)),
      ),
    ),
    h(
      'div',
      {
        key: activeTab,
        className: showEmbeddedView ? 'cr-page-content cr-page-content-embedded' : 'cr-page-content',
        role: 'region',
        'aria-label': 'CodeRuler 页面内容',
        tabIndex: 0,
      },
      snap.error &&
        h('div', { className: 'cr-card', style: { borderColor: '#dc2626', color: '#dc2626' } }, `连接服务异常：${snap.error}`),
      !snap.state
        ? h('div', { className: 'cr-card cr-muted' }, snap.loading ? '正在加载 CodeRuler 配置...' : '未能加载配置。')
        : activeTab === 'config'
          ? h(RoleConfigSection, { state: snap.state, saving, onSave: handleSave })
          : activeTab === 'analytics'
            ? h(TokenAnalyticsSection, null)
            : ctx &&
              h(
                'div',
                { className: 'cr-card cr-page-panel' },
                activeTab === 'reviews'
                  ? h(CodeRulerReviewView, {
                      ctx,
                      key: reviewBindingSessionId,
                      bindingSessionId: reviewBindingSessionId,
                    })
                  : h(CodeRulerArchivesView, {
                      ctx,
                      openView: (view: string) => {
                        if (view === 'code-ruler-review') setActiveTab('reviews')
                      },
                    }),
              ),
    ),
  )
}

export function CodeRulerBundleConfig() {
  const [snap, setSnap] = React.useState(getSharedStateSnapshot)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    void refreshSharedState()
    return subscribeSharedState(() => setSnap(getSharedStateSnapshot()))
  }, [])

  const handleSave = async (payload: Record<string, unknown>) => {
    setSaving(true)
    try {
      await mutateSharedState(payload)
    } finally {
      setSaving(false)
    }
  }

  if (!snap.state) {
    return h('div', { className: 'cr-embed cr-muted' }, '正在加载 CodeRuler 插件设置...')
  }

  return h(
    'div',
    { className: 'cr-embed', style: { paddingTop: '6px' } },
    h(RoleConfigSection, { state: snap.state, saving, compact: true, onSave: handleSave }),
  )
}
