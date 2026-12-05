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
import { CheckIcon, ShieldIcon } from './icons.ts'
import { CodeRulerReviewView } from './review-view.ts'
import { formatIsoShort, formatTokenCount, Fragment, h, React, type ClientContext } from './runtime.ts'

export function CodeRulerSidebarIcon(props: { readonly size?: number }) {
  return h(ShieldIcon, { size: props?.size ?? 16 })
}

const ROLE_META: ReadonlyArray<{
  readonly id: 'spec' | 'dev' | 'drift'
  readonly title: string
  readonly tag: string
  readonly desc: string
  readonly allowHelper: boolean
}> = [
  {
    id: 'spec',
    title: 'Spec · 规范起草',
    tag: '规范',
    desc: '负责编写与修订项目规范、契约文档并提交变更草案，不直接改写受保护文件。',
    allowHelper: true,
  },
  {
    id: 'dev',
    title: 'Dev · 代码实现',
    tag: '开发',
    desc: '依据已批准的规范实施代码修改与验证，可将独立子模块拆分为并行任务。',
    allowHelper: true,
  },
  {
    id: 'drift',
    title: 'Drift · 独立审计',
    tag: '只读审计',
    desc: '在独立只读环境下核验代码实现与规范、判例是否一致，绝不修改文件。',
    allowHelper: false,
  },
]

const AUDIT_TRIGGERS: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: 'spec-meaning-change', label: '规范含义变更' },
  { id: 'spec-scope-change', label: '规范范围变更' },
  { id: 'permission-change', label: '权限与安全变更' },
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
        h('option', { value: 'inherit' }, '跟随主模型'),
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
            !selectedProvider &&
              h(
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
            !selectedModel &&
              h(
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
        h('span', null, '协作与调度'),
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn cr-btn-xs cr-btn-ghost',
            disabled: saving,
            onClick: () => void onSave({ reset: true }),
          },
          '恢复默认',
        ),
      ),
      h(
        'div',
        { className: 'cr-field-row' },
        h(
          'div',
          { className: 'cr-label-col' },
          h('strong', null, '自动分工协作'),
          h('span', { className: 'cr-muted' }, '开启后，助手会按任务性质自动安排规范、开发与审计角色。'),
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
          h('strong', null, '允许拆分并行子任务'),
          h('span', { className: 'cr-muted' }, '允许规范与开发角色将独立模块拆交给轻量模型并行处理。'),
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
          h('span', null, preferences.allowRoleSubagents ? '允许' : '关闭'),
        ),
      ),
      h(
        'div',
        { className: 'cr-field-row' },
        h(
          'div',
          { className: 'cr-label-col' },
          h('strong', null, '并行开发上限'),
          h('span', { className: 'cr-muted' }, '同时改写代码的开发任务最大并发数。'),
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
          [1, 2, 3, 4].map((n) => h('option', { key: n, value: String(n) }, `${n} 个并行任务`)),
        ),
      ),
      !compact &&
        h(
          'div',
          { className: 'cr-field-row', style: { alignItems: 'flex-start' } },
          h(
            'div',
            { className: 'cr-label-col' },
            h('strong', null, '高风险变更自动复核'),
            h('span', { className: 'cr-muted' }, '检测到以下变更时，自动提醒进行只读审计。'),
          ),
          h(
            'div',
            { className: 'cr-audit-triggers' },
            AUDIT_TRIGGERS.map((item) => {
              const checked = preferences.auditOn.includes(item.id)
              return h(
                'label',
                {
                  key: item.id,
                  className: `cr-trigger-chip${checked ? ' is-checked' : ''}`,
                },
                h('input', {
                  type: 'checkbox',
                  checked,
                  disabled: saving,
                  onChange: () => toggleAudit(item.id),
                }),
                checked && h(CheckIcon, { size: 12 }),
                h('span', null, item.label),
              )
            }),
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
              { className: `cr-badge ${role.id === 'drift' ? 'cr-badge-amber' : role.id === 'dev' ? 'cr-badge-green' : 'cr-badge-blue'}` },
              role.tag,
            ),
          ),
          h('p', { className: 'cr-muted', style: { margin: '0 0 10px' } }, role.desc),
          h(ModelOverrideSelector, {
            label: '主模型',
            hint: '执行该角色核心任务时使用的模型。',
            value: cfg.primary,
            providers: availableProviders,
            disabled: saving,
            onChange: (next: ModelOverrideDto) =>
              void onSave({ roles: { [role.id]: { primary: next } } }),
          }),
          role.allowHelper
            ? h(ModelOverrideSelector, {
                label: '子任务轻量模型',
                hint: '拆分并行子任务时使用，推荐高性价比模型。',
                value: cfg.subagent,
                providers: availableProviders,
                disabled: saving || !preferences.allowRoleSubagents,
                onChange: (next: ModelOverrideDto) =>
                  void onSave({ roles: { [role.id]: { subagent: next } } }),
              })
            : h(
                'div',
                { className: 'cr-role-card-footer' },
                '只读隔离角色不支持向下拆分，以确保审计结论完全独立。',
              ),
        )
      }),
    ),
  )
}

const ROLE_COLORS: Record<'lead' | 'spec' | 'dev' | 'drift', { label: string; color: string }> = {
  lead: { label: '主会话', color: 'var(--cr-neutral)' },
  spec: { label: 'Spec 规范', color: 'var(--cr-accent)' },
  dev: { label: 'Dev 开发', color: 'var(--cr-green)' },
  drift: { label: 'Drift 审计', color: 'var(--cr-amber)' },
}

function TokenAnalyticsSection() {
  const [range, setRange] = React.useState<'all' | '7d' | '24h'>('all')
  const [projectIdFilter, setProjectIdFilter] = React.useState<string>('')
  const [scopeTab, setScopeTab] = React.useState<'overview' | 'project' | 'session'>('overview')
  const [summary, setSummary] = React.useState<AnalyticsSummaryDto | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [confirmClear, setConfirmClear] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const latestRequest = React.useRef(0)

  const load = React.useCallback(async (r: 'all' | '7d' | '24h', proj: string) => {
    const request = ++latestRequest.current
    setLoading(true)
    setError(null)
    try {
      const result = await fetchUsageAnalytics(r, proj || undefined)
      if (request === latestRequest.current) setSummary(result)
    } catch (err) {
      if (request === latestRequest.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (request === latestRequest.current) setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void load(range, projectIdFilter)
    return () => {
      latestRequest.current += 1
    }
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
      { className: 'cr-card', style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px', padding: '10px 14px' } },
      h(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
        h(
          'div',
          { className: 'cr-tabs', role: 'tablist', 'aria-label': '统计时间范围' },
          (['all', '7d', '24h'] as const).map((r) =>
            h(
              'button',
              {
                key: r,
                type: 'button',
                role: 'tab',
                'aria-selected': range === r,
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
              'aria-label': '按项目筛选',
              value: projectIdFilter,
              onChange: (e: any) => setProjectIdFilter(e.target.value),
            },
            h('option', { value: '' }, '全部项目'),
            summary.byProject.map((p) =>
              h('option', { key: p.projectId, value: p.projectId }, `${p.projectName} (${formatTokenCount(p.totalTokens)})`),
            ),
          ),
      ),
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn cr-btn-xs',
            'aria-busy': loading,
            onClick: () => void load(range, projectIdFilter),
          },
          loading ? '刷新中…' : '刷新统计',
        ),
        confirmClear
          ? h(
              Fragment,
              null,
              h(
                'button',
                { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-danger', onClick: handleClear },
                '确认清空',
              ),
              h(
                'button',
                { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => setConfirmClear(false) },
                '取消',
              ),
            )
          : h(
              'button',
              { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-ghost', onClick: () => setConfirmClear(true) },
              '清空记录',
            ),
      ),
    ),
    error &&
      h(
        'div',
        { className: 'cr-card', role: 'alert', style: { borderColor: 'var(--cr-danger-fg)', color: 'var(--cr-danger-fg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
        h('span', null, `加载统计失败：${error}`),
        h('button', { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => void load(range, projectIdFilter) }, '重试'),
      ),
    loading && !summary && !error &&
      h(
        'div',
        { className: 'cr-grid-4', style: { marginBottom: '12px' } },
        [0, 1, 2, 3].map((i) =>
          h(
            'div',
            { key: i, className: 'cr-kpi', style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('div', { className: 'cr-skeleton', style: { width: '50%', height: '11px' } }),
            h('div', { className: 'cr-skeleton', style: { width: '70%', height: '22px' } }),
          ),
        ),
      ),
    summary &&
      h(
        Fragment,
        null,
        h(
          'div',
          { className: 'cr-grid-4', style: { marginBottom: '12px' } },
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
            h('div', { className: 'cr-kpi-label' }, '模型调用'),
            h('div', { className: 'cr-kpi-val' }, String(summary.totals.calls)),
            h('div', { className: 'cr-muted' }, `推理 ${formatTokenCount(summary.totals.reasoningTokens)}`),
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
            h('div', { className: 'cr-kpi-label' }, '项目 / 会话'),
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
            h('span', null, '角色用量分布'),
            h(
              'div',
              { className: 'cr-tabs', role: 'tablist', 'aria-label': '用量明细视图' },
              h(
                'button',
                { type: 'button', role: 'tab', 'aria-selected': scopeTab === 'overview', className: `cr-tab${scopeTab === 'overview' ? ' is-active' : ''}`, onClick: () => setScopeTab('overview') },
                '按模型',
              ),
              h(
                'button',
                { type: 'button', role: 'tab', 'aria-selected': scopeTab === 'project', className: `cr-tab${scopeTab === 'project' ? ' is-active' : ''}`, onClick: () => setScopeTab('project') },
                `按项目 (${summary.byProject.length})`,
              ),
              h(
                'button',
                { type: 'button', role: 'tab', 'aria-selected': scopeTab === 'session', className: `cr-tab${scopeTab === 'session' ? ' is-active' : ''}`, onClick: () => setScopeTab('session') },
                `按会话 (${summary.bySession.length})`,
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
                    { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 600, fontSize: '12px' } },
                    h('span', { style: { width: '7px', height: '7px', borderRadius: '99px', background: ROLE_COLORS[r.role].color } }),
                    ROLE_COLORS[r.role].label,
                  ),
                  h('span', { className: 'cr-badge' }, `${r.sharePct}%`),
                ),
                h('div', { style: { fontSize: '16px', fontWeight: 700 } }, formatTokenCount(r.totalTokens)),
                h('div', { className: 'cr-muted', style: { fontSize: '11px' } }, `主模型 ${formatTokenCount(r.primaryTokens)} · 子任务 ${formatTokenCount(r.helperTokens)}`),
                h('div', { className: 'cr-muted', style: { fontSize: '11px' } }, `${r.calls} 次调用${r.topModel ? ` · ${r.topModel}` : ''}`),
              ),
            ),
          ),
          h(
            'div',
            { key: scopeTab, className: 'cr-table-wrap cr-view-enter' },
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
                    h('th', null, '模型'),
                    h('th', null, '调用'),
                    h('th', null, '输入'),
                    h('th', null, '缓存读'),
                    h('th', null, '输出'),
                    h('th', null, '总计'),
                    h('th', null, '占比'),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  summary.byModel.length === 0
                    ? h('tr', null, h('td', { colSpan: 7, className: 'cr-muted' }, '暂无消耗数据，运行会话后将自动记录。'))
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
                    h('th', null, '主会话'),
                    h('th', null, 'Spec'),
                    h('th', null, 'Dev'),
                    h('th', null, 'Drift'),
                    h('th', null, '总计'),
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
                    h('th', null, '项目'),
                    h('th', null, '会话'),
                    h('th', null, '主会话 / Spec / Dev / Drift'),
                    h('th', null, '主要模型'),
                    h('th', null, '总计'),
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
                          h('td', { title: s.projectRoot }, h('strong', null, s.projectName)),
                          h('td', { style: { fontFamily: 'var(--cr-font-mono)', fontSize: '11px' }, title: s.rootSessionId }, `#${s.rootSessionId.slice(0, 8)}`),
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
      ),
  )
}

const CONTROL_PAGES = [
  { value: 'config', label: '角色与模型' },
  { value: 'analytics', label: '用量统计' },
  { value: 'reviews', label: '提案审阅' },
  { value: 'archives', label: '规范档案' },
] as const

type ControlPage = (typeof CONTROL_PAGES)[number]['value']

function useControlPlaneState() {
  const [snap, setSnap] = React.useState(getSharedStateSnapshot)
  React.useEffect(() => {
    const unsubscribe = subscribeSharedState(() => setSnap(getSharedStateSnapshot()))
    const current = getSharedStateSnapshot()
    setSnap(current)
    if (current.state && !current.loading) void refreshSharedState()
    return unsubscribe
  }, [])
  return snap
}

function renderConnectionError(error: string) {
  return h(
    'div',
    {
      className: 'cr-card',
      role: 'alert',
      style: { borderColor: 'var(--cr-danger-fg)', color: 'var(--cr-danger-fg)', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
    },
    h('span', null, `连接服务异常：${error}`),
    h('button', { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => void refreshSharedState() }, '重试'),
  )
}

export function CodeRulerMainPage(props: { readonly ctx?: ClientContext }) {
  const snap = useControlPlaneState()
  const [activeTab, setActiveTab] = React.useState<ControlPage>('config')
  const [saving, setSaving] = React.useState(false)
  const [saveNotice, setSaveNotice] = React.useState<{ readonly text: string; readonly isError: boolean } | null>(null)

  React.useEffect(() => {
    if (!saveNotice || saveNotice.isError) return
    const timer = setTimeout(() => setSaveNotice(null), 2600)
    return () => clearTimeout(timer)
  }, [saveNotice])

  const handleSave = async (payload: Record<string, unknown>) => {
    setSaving(true)
    setSaveNotice(null)
    try {
      await mutateSharedState(payload)
      setSaveNotice({ text: '已保存', isError: false })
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
  const connectionError = !snap.loading && snap.error

  return h(
    'div',
    { className: 'cr-page' },
    h(
      'div',
      { className: 'cr-header' },
      h(
        'div',
        { className: 'cr-title-group' },
        h(CodeRulerSidebarIcon, { size: 20 }),
        h('h1', { className: 'cr-title' }, 'CodeRuler'),
        h('span', { className: 'cr-badge' }, `v${snap.state?.version ?? '0.2.12'}`),
        saveNotice && h('span', { className: `cr-badge ${saveNotice.isError ? 'cr-badge-red' : 'cr-badge-green'}` }, saveNotice.text),
      ),
      h(
        'select',
        {
          className: 'cr-select',
          'aria-label': 'CodeRuler 页面',
          style: { maxWidth: '100%' },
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
      connectionError && renderConnectionError(connectionError),
      !snap.state
        ? !connectionError && h(
            'div',
            { className: 'cr-card', style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('div', { className: 'cr-skeleton', style: { width: '32%' } }),
            h('div', { className: 'cr-skeleton', style: { width: '78%' } }),
          )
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
  const snap = useControlPlaneState()
  const [saving, setSaving] = React.useState(false)
  const connectionError = !snap.loading && snap.error

  const handleSave = async (payload: Record<string, unknown>) => {
    setSaving(true)
    try {
      await mutateSharedState(payload)
    } finally {
      setSaving(false)
    }
  }

  if (!snap.state) {
    return h(
      'div',
      { className: 'cr-embed', style: { display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '6px' } },
      connectionError
        ? renderConnectionError(connectionError)
        : [
            h('div', { key: 'heading', className: 'cr-skeleton', style: { width: '40%' } }),
            h('div', { key: 'body', className: 'cr-skeleton', style: { width: '85%' } }),
          ],
    )
  }

  return h(
    'div',
    { className: 'cr-embed', style: { paddingTop: '6px' } },
    connectionError && renderConnectionError(connectionError),
    h(RoleConfigSection, { state: snap.state, saving, compact: true, onSave: handleSave }),
  )
}
