import {
  fetchArchives,
  postArchivePrecedent,
  postArchiveSave,
  resolveClientSessionCwd,
  sendPromptToSession,
  type ArchiveCaseDto,
  type ArchiveCategoryDto,
  type ArchiveDocSummaryDto,
  type ArchiveOutlineDto,
  type ArchivePrecedentDto,
  type ArchivesResponseDto,
} from './api.ts'
import { formatIsoShort, Fragment, h, isPrimarySubmitShortcut, primaryModifierLabel, React, type ClientContext } from './runtime.ts'

export interface ArchivesViewProps {
  readonly ctx: ClientContext
  readonly sessionId?: string
  readonly openView?: (view: string, focus?: string) => void
}

const CATEGORY_LABELS: Record<ArchiveCategoryDto, string> = {
  software_spec: '软件规范',
  dev_spec: '开发规范',
  precedent_doc: '判例法文档',
  governance_doc: '治理文档',
}

const CATEGORY_BADGE_CLS: Record<ArchiveCategoryDto, string> = {
  software_spec: 'cr-badge-blue',
  dev_spec: 'cr-badge-green',
  precedent_doc: 'cr-badge-amber',
  governance_doc: 'cr-badge',
}

type SelectedArchiveItem =
  | { readonly kind: 'doc'; readonly path: string }
  | { readonly kind: 'precedent'; readonly precedentId: string }
  | { readonly kind: 'case'; readonly caseId: string }

interface PromptModalState {
  readonly mode: 'ask' | 'revise'
  readonly targetLabel: string
  readonly anchorContext: string
  readonly initialText: string
}

export function CodeRulerArchivesView(props: ArchivesViewProps) {
  const { ctx, sessionId, openView } = props
  const detectedCwd = resolveClientSessionCwd(ctx, sessionId)
  const [overrideProjectRoot, setOverrideProjectRoot] = React.useState('')
  const [filterCat, setFilterCat] = React.useState<'all' | ArchiveCategoryDto | 'precedents'>('all')
  const [search, setSearch] = React.useState('')
  const [selection, setSelection] = React.useState<SelectedArchiveItem | null>(null)
  const [data, setData] = React.useState<ArchivesResponseDto | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [notice, setNotice] = React.useState<{ readonly text: string; readonly prompt?: string } | null>(null)

  const [highlightLine, setHighlightLine] = React.useState<number | null>(null)
  const [rightTab, setRightTab] = React.useState<'content' | 'edit' | 'history'>('content')
  const [editTitle, setEditTitle] = React.useState('')
  const [editCategory, setEditCategory] = React.useState<ArchiveCategoryDto>('software_spec')
  const [editContent, setEditContent] = React.useState('')
  const [editRationale, setEditRationale] = React.useState('')
  const [editInSpecFiles, setEditInSpecFiles] = React.useState(true)
  const [editProtected, setEditProtected] = React.useState(false)

  const [promptModal, setPromptModal] = React.useState<PromptModalState | null>(null)
  const [promptText, setPromptText] = React.useState('')

  const [newDocOpen, setNewDocOpen] = React.useState(false)
  const [newPath, setNewPath] = React.useState('specs/software-spec.md')
  const [newCat, setNewCat] = React.useState<ArchiveCategoryDto>('software_spec')
  const [newTitle, setNewTitle] = React.useState('')
  const [newContent, setNewContent] = React.useState('')
  const [newRationale, setNewRationale] = React.useState('初始化规范档案条目')
  const [newProtect, setNewProtect] = React.useState(true)

  const [editingPrecedentId, setEditingPrecedentId] = React.useState<string | null>(null)
  const [editingRulingText, setEditingRulingText] = React.useState('')

  const activeProjectRoot = overrideProjectRoot || detectedCwd || undefined

  const loadArchives = React.useCallback(
    async (docPath?: string) => {
      setLoading(true)
      setError(null)
      try {
        const res = await fetchArchives({
          sessionId,
          projectRoot: activeProjectRoot,
          path: docPath || undefined,
        })
        setData(res)
        if (res.activeDocument) {
          setEditTitle(res.activeDocument.title)
          setEditCategory(res.activeDocument.category)
          setEditContent(res.activeDocument.content ?? '')
          setEditInSpecFiles(res.activeDocument.inSpecFiles)
          setEditProtected(res.activeDocument.protected)
          setSelection((prev) =>
            prev && (prev.kind === 'precedent' || prev.kind === 'case')
              ? prev
              : { kind: 'doc', path: res.activeDocument!.path },
          )
        } else if (res.precedents.length > 0) {
          setSelection((prev) => prev ?? { kind: 'precedent', precedentId: res.precedents[0].precedentId })
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setLoading(false)
      }
    },
    [sessionId, activeProjectRoot],
  )

  React.useEffect(() => {
    void loadArchives(selection?.kind === 'doc' ? selection.path : undefined)
  }, [activeProjectRoot, sessionId])

  React.useEffect(() => {
    if (!promptModal && !newDocOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPromptModal(null)
        setNewDocOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [promptModal, newDocOpen])

  const openPromptDialog = (cfg: PromptModalState) => {
    setPromptModal(cfg)
    setPromptText(cfg.initialText)
  }

  const handleSendPrompt = async () => {
    if (!promptModal || !promptText.trim()) return
    const fullPrompt = [
      promptModal.mode === 'ask'
        ? `请基于 CodeRuler「档案」条目回答以下问题：${promptModal.targetLabel}`
        : `请 Spec 角色按以下要求修订 CodeRuler「档案」条目：${promptModal.targetLabel}`,
      promptModal.anchorContext,
      '',
      promptModal.mode === 'ask' ? `### 问题` : `### 修订要求`,
      promptText.trim(),
      promptModal.mode === 'revise'
        ? '\n请通过 `sdd_propose` / `sdd_revise` + `sdd_request_review` 提交修订差异供「审阅」，不要直接覆盖受保护规范。'
        : '',
    ]
      .filter(Boolean)
      .join('\n')

    setBusy(true)
    try {
      const sent = await sendPromptToSession(ctx, sessionId, fullPrompt)
      setPromptModal(null)
      setNotice({
        text: sent
          ? `已将关于「${promptModal.targetLabel}」的${promptModal.mode === 'ask' ? '提问' : '修订指令'}发送至当前会话。`
          : '当前会话暂不支持自动注入消息，请复制下方提示词手动发送：',
        prompt: fullPrompt,
      })
    } finally {
      setBusy(false)
    }
  }

  const handleSaveExistingDoc = async (mode: 'propose' | 'apply_now') => {
    if (!data?.activeDocument) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await postArchiveSave({
        sessionId,
        projectRoot: data.projectRoot ?? activeProjectRoot,
        path: data.activeDocument.path,
        title: editTitle,
        category: editCategory,
        content: editContent,
        rationale: editRationale.trim() || `在线更新 ${data.activeDocument.path}`,
        mode,
        registerInSpecFiles: editInSpecFiles,
        protectWithApproval: editProtected,
      })
      setEditRationale('')
      setRightTab('content')
      setNotice({
        text:
          mode === 'propose'
            ? `已生成修订提案 ${res.proposalId} 并提交至「审阅」界面（原文件暂未修改，可审阅后批准应用）。`
            : `已批准并直接写入 ${data.activeDocument.path}（完整审计提案 ${res.proposalId} 已记入溯源历史）。`,
      })
      await loadArchives(data.activeDocument.path)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCreateNewDoc = async (mode: 'propose' | 'apply_now') => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await postArchiveSave({
        sessionId,
        projectRoot: data?.projectRoot ?? activeProjectRoot,
        path: newPath.trim(),
        category: newCat,
        title: newTitle.trim() || undefined,
        content: newContent,
        rationale: newRationale.trim() || '新建规范档案条目',
        mode,
        registerInSpecFiles: true,
        protectWithApproval: newProtect,
      })
      setNewDocOpen(false)
      setSelection({ kind: 'doc', path: res.detail?.path ?? newPath.trim() })
      setNotice({
        text:
          mode === 'propose'
            ? `已创建档案提案 ${res.proposalId}，可在「审阅」中查看并批准生效。`
            : `已新建规范档案 ${res.detail?.path ?? newPath.trim()}（审计提案 ${res.proposalId} 已记入溯源）。`,
      })
      await loadArchives(res.detail?.path ?? newPath.trim())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handlePrecedentAction = async (
    precedentId: string,
    action: 'revoke' | 'update_ruling',
    rulingText?: string,
  ) => {
    setBusy(true)
    setError(null)
    try {
      await postArchivePrecedent({
        sessionId,
        projectRoot: data?.projectRoot ?? activeProjectRoot,
        precedentId,
        action,
        ...(rulingText !== undefined ? { rulingText } : {}),
      })
      setEditingPrecedentId(null)
      await loadArchives(selection?.kind === 'doc' ? selection.path : undefined)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const q = search.trim().toLowerCase()
  const filteredDocs = (data?.documents ?? []).filter((d: ArchiveDocSummaryDto) => {
    if (filterCat === 'precedents') return false
    if (filterCat !== 'all' && d.category !== filterCat) return false
    if (!q) return true
    return (
      d.path.toLowerCase().includes(q) ||
      d.title.toLowerCase().includes(q) ||
      CATEGORY_LABELS[d.category].includes(q)
    )
  })
  const showStructuredCases = filterCat === 'all' || filterCat === 'precedents'
  const filteredPrecedents = showStructuredCases
    ? (data?.precedents ?? []).filter(
        (p) =>
          !q ||
          p.precedentId.toLowerCase().includes(q) ||
          p.rulingText.toLowerCase().includes(q) ||
          p.targetObject.toLowerCase().includes(q),
      )
    : []
  const filteredCases = showStructuredCases
    ? (data?.cases ?? []).filter(
        (c) =>
          !q ||
          c.caseId.toLowerCase().includes(q) ||
          c.intent.toLowerCase().includes(q) ||
          c.diffRef.toLowerCase().includes(q),
      )
    : []

  const activeDoc = selection?.kind === 'doc' ? data?.activeDocument ?? null : null
  const activePrecedent: ArchivePrecedentDto | null =
    selection?.kind === 'precedent'
      ? (data?.precedents ?? []).find((p) => p.precedentId === selection.precedentId) ?? null
      : null
  const activeCase: ArchiveCaseDto | null =
    selection?.kind === 'case'
      ? (data?.cases ?? []).find((c) => c.caseId === selection.caseId) ?? null
      : null

  const docLines = activeDoc?.content !== null && activeDoc?.content !== undefined
    ? activeDoc.content.split(/\r?\n/)
    : []

  return h(
    'div',
    { className: 'cr-archive-shell' },
    // Topbar
    h(
      'div',
      { className: 'cr-view-topbar' },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
        h('strong', null, '规范与判例档案库 · 全量可溯源非代码文本'),
        data?.projectRoot && h('span', { className: 'cr-badge cr-path-badge', title: data.projectRoot }, data.projectRoot),
        data &&
          data.knownProjects.length > 0 &&
          h(
            'select',
            {
              className: 'cr-select',
              value: overrideProjectRoot || data.projectRoot || '',
              onChange: (e: any) => {
                setSelection(null)
                setHighlightLine(null)
                setOverrideProjectRoot(e.target.value)
              },
            },
            !data.projectRoot && h('option', { value: '' }, '选择工作区...'),
            data.knownProjects.map((p) =>
              h('option', { key: p.projectId, value: p.projectRoot }, p.projectName),
            ),
          ),
      ),
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
        h('input', {
          type: 'text',
          className: 'cr-input',
          placeholder: '搜索规范文档 / 判例...',
          value: search,
          onChange: (e: any) => setSearch(e.target.value),
          style: { width: '190px' },
        }),
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn cr-btn-xs cr-btn-primary',
            onClick: () => {
              setNewPath('specs/software-spec.md')
              setNewCat('software_spec')
              setNewTitle('')
              setNewContent('# 软件规范\n\n## §1 目标与范围 (REQ-01)\n- 在此编写正式约定。\n')
              setNewRationale('初始化规范档案条目')
              setNewDocOpen(true)
            },
          },
          '+ 新建档案',
        ),
        openView &&
          h(
            'button',
            { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => openView('code-ruler-review', '') },
            '前往「审阅」',
          ),
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn cr-btn-xs',
            disabled: loading || busy,
            onClick: () => void loadArchives(selection?.kind === 'doc' ? selection.path : undefined),
          },
          loading ? '加载中...' : '刷新',
        ),
      ),
    ),
    // Category Filter Bar
    h(
      'div',
      { style: { padding: '8px 16px', borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16))', display: 'flex', gap: '6px', flexWrap: 'wrap' } },
      ([
        { id: 'all', label: `全部 (${(data?.documents.length ?? 0) + (data?.precedents.length ?? 0) + (data?.cases.length ?? 0)})` },
        { id: 'software_spec', label: '软件规范' },
        { id: 'dev_spec', label: '开发规范' },
        { id: 'precedent_doc', label: '判例法文档' },
        { id: 'governance_doc', label: '治理文档' },
        { id: 'precedents', label: `判例与案例台账 (${(data?.precedents.length ?? 0) + (data?.cases.length ?? 0)})` },
      ] as const).map((cat) =>
        h(
          'button',
          {
            key: cat.id,
            type: 'button',
            className: `cr-tab${filterCat === cat.id ? ' is-active' : ''}`,
            onClick: () => setFilterCat(cat.id),
          },
          cat.label,
        ),
      ),
    ),
    error &&
      h('div', { style: { padding: '8px 16px', background: 'rgba(220,38,38,0.1)', color: '#dc2626', fontSize: '12px' } }, error),
    notice &&
      h(
        'div',
        { style: { padding: '8px 16px', background: 'rgba(22,163,74,0.1)', borderBottom: '1px solid rgba(22,163,74,0.25)', fontSize: '12px' } },
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('span', null, notice.text),
          h(
            'div',
            { style: { display: 'flex', gap: '6px' } },
            openView &&
              notice.prompt &&
              h(
                'button',
                { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-primary', onClick: () => openView('chat', '') },
                '切回「对话」查看',
              ),
            h(
              'button',
              { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => setNotice(null) },
              '关闭',
            ),
          ),
        ),
        notice.prompt &&
          h(
            'pre',
            { style: { margin: '6px 0 0', padding: '8px', background: 'rgba(0,0,0,0.06)', borderRadius: '6px', whiteSpace: 'pre-wrap', fontSize: '11px' } },
            notice.prompt,
          ),
      ),
    // Split View
    h(
      'div',
      { className: 'cr-split' },
      // Left Registry List
      h(
        'div',
        { className: 'cr-left-rail' },
        filteredDocs.length > 0 &&
          h('div', { className: 'cr-muted', style: { padding: '2px 4px', fontWeight: 600 } }, `规范文档 (${filteredDocs.length})`),
        filteredDocs.map((doc) => {
          const isSelected = selection?.kind === 'doc' && selection.path === doc.path
          return h(
            'button',
            {
              key: doc.path,
              type: 'button',
              className: `cr-rail-item${isSelected ? ' is-active' : ''}`,
              onClick: () => {
                setSelection({ kind: 'doc', path: doc.path })
                setHighlightLine(null)
                setRightTab('content')
                void loadArchives(doc.path)
              },
            },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' } },
              h('span', { className: `cr-badge ${CATEGORY_BADGE_CLS[doc.category]}` }, CATEGORY_LABELS[doc.category]),
              doc.protected && h('span', { className: 'cr-badge cr-badge-amber', title: '受 approval.requiredFor 审批保护' }, '🔒 保护'),
            ),
            h('strong', { style: { fontSize: '12px', wordBreak: 'break-word' } }, doc.title),
            h('div', { className: 'cr-muted', style: { fontSize: '11px', fontFamily: 'monospace' } }, doc.path),
            h(
              'div',
              { className: 'cr-muted', style: { fontSize: '11px' } },
              `${doc.lineCount} 行 · ${doc.revisionCount} 修订${doc.linkedPrecedentCount > 0 ? ` · ${doc.linkedPrecedentCount} 判例` : ''}${doc.pendingProposalId ? ' · 待审' : ''}`,
            ),
          )
        }),
        filteredPrecedents.length > 0 &&
          h('div', { className: 'cr-muted', style: { padding: '8px 4px 2px', fontWeight: 600 } }, `结构化判例 (${filteredPrecedents.length})`),
        filteredPrecedents.map((p) => {
          const isSelected = selection?.kind === 'precedent' && selection.precedentId === p.precedentId
          return h(
            'button',
            {
              key: p.precedentId,
              type: 'button',
              className: `cr-rail-item${isSelected ? ' is-active' : ''}`,
              onClick: () => setSelection({ kind: 'precedent', precedentId: p.precedentId }),
            },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' } },
              h('span', { className: 'cr-badge cr-badge-amber' }, p.precedentId),
              h(
                'span',
                { className: `cr-badge ${p.revoked ? 'cr-badge-red' : p.usedCount >= p.maxUses ? 'cr-badge' : 'cr-badge-green'}` },
                p.revoked ? '已撤销' : `${p.usedCount}/${p.maxUses}`,
              ),
            ),
            h('strong', { style: { fontSize: '12px' } }, `${p.targetObject} (${p.allowedOperation})`),
            h('div', { className: 'cr-muted', style: { fontSize: '11px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, p.rulingText),
          )
        }),
        filteredCases.length > 0 &&
          h('div', { className: 'cr-muted', style: { padding: '8px 4px 2px', fontWeight: 600 } }, `审计案例记录 (${filteredCases.length})`),
        filteredCases.map((c) => {
          const isSelected = selection?.kind === 'case' && selection.caseId === c.caseId
          return h(
            'button',
            {
              key: c.caseId,
              type: 'button',
              className: `cr-rail-item${isSelected ? ' is-active' : ''}`,
              onClick: () => setSelection({ kind: 'case', caseId: c.caseId }),
            },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' } },
              h('span', { className: 'cr-badge' }, c.caseId),
              h('span', { className: `cr-badge ${c.status === 'GRADUATED' ? 'cr-badge-green' : 'cr-badge-amber'}` }, c.status),
            ),
            h('div', { style: { fontSize: '12px' } }, c.intent),
          )
        }),
        filteredDocs.length === 0 &&
          filteredPrecedents.length === 0 &&
          filteredCases.length === 0 &&
          h('div', { className: 'cr-muted', style: { padding: '12px 6px' } }, '暂无匹配档案条目，可点击右上角「+ 新建档案」创建规范文档。'),
      ),
      // Right Traceable Inspector
      h(
        'div',
        { className: 'cr-main-pane' },
        activeDoc &&
          h(
            Fragment,
            null,
            h(
              'div',
              { className: 'cr-card' },
              h(
                'div',
                { className: 'cr-card-title' },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                  h('span', { className: `cr-badge ${CATEGORY_BADGE_CLS[activeDoc.category]}` }, CATEGORY_LABELS[activeDoc.category]),
                  h('span', null, activeDoc.title),
                  activeDoc.protected && h('span', { className: 'cr-badge cr-badge-amber' }, '🔒 需人工审批保护'),
                  activeDoc.inSpecFiles && h('span', { className: 'cr-badge cr-badge-blue' }, '正式 specFiles'),
                ),
                h(
                  'div',
                  { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'cr-btn cr-btn-xs',
                      onClick: () =>
                        openPromptDialog({
                          mode: 'ask',
                          targetLabel: activeDoc.path,
                          anchorContext: `文档：\`${activeDoc.path}\`（类别：${CATEGORY_LABELS[activeDoc.category]}，SHA256：${activeDoc.sha256 ?? '无'}）`,
                          initialText: `请解释「${activeDoc.path}」中的核心约束、边界条件以及当前代码库是否完全符合。`,
                        }),
                    },
                    '💬 对此文档提问',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'cr-btn cr-btn-xs cr-btn-amber',
                      onClick: () =>
                        openPromptDialog({
                          mode: 'revise',
                          targetLabel: activeDoc.path,
                          anchorContext: `文档：\`${activeDoc.path}\`（类别：${CATEGORY_LABELS[activeDoc.category]}，SHA256：${activeDoc.sha256 ?? '无'}）`,
                          initialText: `请补充或修订「${activeDoc.path}」的以下条款：\n- `,
                        }),
                    },
                    '✨ 要求 Spec 修订',
                  ),
                ),
              ),
              h(
                'div',
                { className: 'cr-muted', style: { fontSize: '11px', marginBottom: '8px' } },
                `路径：${activeDoc.path} · 行数：${activeDoc.lineCount} · SHA256：${activeDoc.sha256 ? activeDoc.sha256.slice(0, 12) : '磁盘尚未创建'} · 最近修订：${formatIsoShort(activeDoc.updatedAt)}`,
              ),
              activeDoc.pendingProposalId &&
                h(
                  'div',
                  { style: { marginBottom: '8px', padding: '6px 10px', borderRadius: '8px', background: 'rgba(217,119,6,0.1)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
                  h('span', { style: { fontSize: '12px' } }, `当前存在待审阅提案 ${activeDoc.pendingProposalId} 涉及此文档。`),
                  openView &&
                    h(
                      'button',
                      { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-primary', onClick: () => openView('code-ruler-review', '') },
                      '前往「审阅」处理',
                    ),
                ),
              h(
                'div',
                { className: 'cr-tabs' },
                h(
                  'button',
                  { type: 'button', className: `cr-tab${rightTab === 'content' ? ' is-active' : ''}`, onClick: () => setRightTab('content') },
                  '条款目录与正文',
                ),
                h(
                  'button',
                  { type: 'button', className: `cr-tab${rightTab === 'edit' ? ' is-active' : ''}`, onClick: () => setRightTab('edit') },
                  '在线编辑与发布',
                ),
                h(
                  'button',
                  { type: 'button', className: `cr-tab${rightTab === 'history' ? ' is-active' : ''}`, onClick: () => setRightTab('history') },
                  `溯源历史 (${activeDoc.history.length})`,
                ),
              ),
            ),
            rightTab === 'content' &&
              h(
                Fragment,
                null,
                activeDoc.outline.length > 0 &&
                  h(
                    'div',
                    { className: 'cr-card' },
                    h('div', { className: 'cr-card-title' }, h('span', null, `规范条款目录 (${activeDoc.outline.length}) — 点击可定位或对单条提问/改写`)),
                    h(
                      'div',
                      { className: 'cr-outline-list' },
                      activeDoc.outline.map((item: ArchiveOutlineDto, idx: number) =>
                        h(
                          'div',
                          { key: `${item.line}-${idx}`, className: 'cr-outline-item' },
                          h(
                            'button',
                            {
                              type: 'button',
                              style: {
                                appearance: 'none',
                                border: 'none',
                                background: 'transparent',
                                color: 'inherit',
                                cursor: 'pointer',
                                textAlign: 'left',
                                flex: 1,
                                paddingLeft: `${(item.level - 1) * 14}px`,
                                fontWeight: item.level === 1 ? 600 : 400,
                              },
                              onClick: () => {
                                setHighlightLine(item.line)
                                const el = typeof document !== 'undefined' ? document.getElementById(`cr-doc-line-${item.line}`) : null
                                el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                              },
                            },
                            h('span', { className: 'cr-muted', style: { fontFamily: 'monospace', marginRight: '8px' } }, `L${item.line}`),
                            item.heading,
                            item.clauseId &&
                              h('span', { className: 'cr-badge cr-badge-blue', style: { marginLeft: '6px' } }, item.clauseId),
                          ),
                          h(
                            'div',
                            { style: { display: 'flex', gap: '4px' } },
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'cr-btn cr-btn-xs',
                                onClick: () => {
                                  const excerpt = docLines.slice(Math.max(0, item.line - 1), item.line + 5).join('\n')
                                  openPromptDialog({
                                    mode: 'ask',
                                    targetLabel: `${activeDoc.path}#L${item.line} (${item.heading})`,
                                    anchorContext: `文件：\`${activeDoc.path}\` 第 ${item.line} 行\n章节：${item.heading}\n\`\`\`\n${excerpt}\n\`\`\``,
                                    initialText: `关于条款「${item.heading}」（${activeDoc.path}:L${item.line}），请说明其具体验收标准与潜在冲突点：`,
                                  })
                                },
                              },
                              '提问',
                            ),
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'cr-btn cr-btn-xs cr-btn-amber',
                                onClick: () => {
                                  const excerpt = docLines.slice(Math.max(0, item.line - 1), item.line + 6).join('\n')
                                  openPromptDialog({
                                    mode: 'revise',
                                    targetLabel: `${activeDoc.path}#L${item.line} (${item.heading})`,
                                    anchorContext: `文件：\`${activeDoc.path}\` 第 ${item.line} 行\n章节：${item.heading}\n\`\`\`\n${excerpt}\n\`\`\``,
                                    initialText: `请修订条款「${item.heading}」（${activeDoc.path}:L${item.line}）：\n- `,
                                  })
                                },
                              },
                              '改此条',
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                activeDoc.content === null
                  ? h('div', { className: 'cr-card cr-muted' }, '该文档尚未写入磁盘，请前往「在线编辑与发布」或批准对应提案。')
                  : h(
                      'div',
                      { className: 'cr-doc-viewer' },
                      docLines.map((lineText, idx) => {
                        const lineNum = idx + 1
                        const highlighted = highlightLine === lineNum
                        return h(
                          'div',
                          { key: lineNum, id: `cr-doc-line-${lineNum}`, className: `cr-doc-line${highlighted ? ' is-highlight' : ''}` },
                          h('span', { className: 'cr-diff-ln' }, String(lineNum)),
                          h('span', { style: { paddingLeft: '10px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, lineText || ' '),
                        )
                      }),
                    ),
              ),
            rightTab === 'edit' &&
              h(
                'div',
                { className: 'cr-card' },
                h('div', { className: 'cr-card-title' }, h('span', null, `编辑档案：${activeDoc.path}`)),
                h(
                  'div',
                  { style: { display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '8px', marginBottom: '10px' } },
                  h('input', {
                    type: 'text',
                    className: 'cr-input',
                    placeholder: '档案标题',
                    value: editTitle,
                    onChange: (e: any) => setEditTitle(e.target.value),
                  }),
                  h(
                    'select',
                    {
                      className: 'cr-select',
                      value: editCategory,
                      onChange: (e: any) => setEditCategory(e.target.value as ArchiveCategoryDto),
                    },
                    h('option', { value: 'software_spec' }, '软件规范'),
                    h('option', { value: 'dev_spec' }, '开发规范'),
                    h('option', { value: 'precedent_doc' }, '判例法文档'),
                    h('option', { value: 'governance_doc' }, '治理文档'),
                  ),
                ),
                h('textarea', {
                  className: 'cr-textarea',
                  style: { minHeight: '260px', fontFamily: 'monospace', fontSize: '12px', marginBottom: '10px' },
                  value: editContent,
                  onChange: (e: any) => setEditContent(e.target.value),
                }),
                h('input', {
                  type: 'text',
                  className: 'cr-input',
                  style: { width: '100%', marginBottom: '10px' },
                  placeholder: '本次修改的溯源说明 / Rationale（必填或自动填充）...',
                  value: editRationale,
                  onChange: (e: any) => setEditRationale(e.target.value),
                }),
                h(
                  'div',
                  { style: { display: 'flex', gap: '16px', flexWrap: 'wrap', marginBottom: '12px' } },
                  h(
                    'label',
                    { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                    h('input', {
                      type: 'checkbox',
                      checked: editInSpecFiles,
                      onChange: (e: any) => setEditInSpecFiles(Boolean(e.target.checked)),
                    }),
                    h('span', null, '纳入 .dsh/spec-dev-drift.json (specFiles)'),
                  ),
                  h(
                    'label',
                    { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                    h('input', {
                      type: 'checkbox',
                      checked: editProtected,
                      onChange: (e: any) => setEditProtected(Boolean(e.target.checked)),
                    }),
                    h('span', null, '启用写保护 (approval.requiredFor)'),
                  ),
                ),
                h(
                  'div',
                  { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'cr-btn cr-btn-primary',
                      disabled: busy,
                      onClick: () => void handleSaveExistingDoc('propose'),
                    },
                    '保存并提交「审阅」',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'cr-btn cr-btn-green',
                      disabled: busy,
                      onClick: () => void handleSaveExistingDoc('apply_now'),
                    },
                    '直接批准并写入（记入溯源）',
                  ),
                ),
              ),
            rightTab === 'history' &&
              h(
                Fragment,
                null,
                h(
                  'div',
                  { className: 'cr-card' },
                  h('div', { className: 'cr-card-title' }, h('span', null, '完整可溯源修订与审批时间线')),
                  activeDoc.history.length === 0
                    ? h('div', { className: 'cr-muted' }, '尚无提案修订记录。首次在此或由 Spec 提交修改后，所有历史版本与授权来源将留存于此。')
                    : h(
                        'table',
                        { className: 'cr-table' },
                        h(
                          'thead',
                          null,
                          h(
                            'tr',
                            null,
                            h('th', null, '提案版本'),
                            h('th', null, '标题 / 理由'),
                            h('th', null, '状态'),
                            h('th', null, '审批决策与来源'),
                            h('th', null, '时间'),
                          ),
                        ),
                        h(
                          'tbody',
                          null,
                          activeDoc.history.map((item) =>
                            h(
                              'tr',
                              { key: `${item.proposalId}@${item.revision}` },
                              h('td', { style: { fontFamily: 'monospace' } }, `${item.proposalId}@v${item.revision} (#${item.shortCode})`),
                              h(
                                'td',
                                null,
                                h('div', null, h('strong', null, item.title)),
                                h('div', { className: 'cr-muted' }, item.rationale),
                              ),
                              h('td', null, h('span', { className: 'cr-badge' }, `${item.state}${item.applyStatus ? ` / ${item.applyStatus}` : ''}`)),
                              h(
                                'td',
                                { className: 'cr-muted', style: { fontSize: '11px' } },
                                item.decision
                                  ? `${item.decision} (${String(item.decisionSource?.kind ?? 'manual')})`
                                  : '待决策',
                              ),
                              h('td', { className: 'cr-muted' }, formatIsoShort(item.decidedAt ?? item.createdAt)),
                            ),
                          ),
                        ),
                      ),
                ),
                (activeDoc.linkedCases.length > 0 || activeDoc.linkedPrecedents.length > 0) &&
                  h(
                    'div',
                    { className: 'cr-card' },
                    h('div', { className: 'cr-card-title' }, h('span', null, `关联判例 (${activeDoc.linkedPrecedents.length}) 与审计案例 (${activeDoc.linkedCases.length})`)),
                    activeDoc.linkedPrecedents.map((p) =>
                      h(
                        'div',
                        { key: p.precedentId, style: { padding: '6px 0', borderTop: '1px dashed rgba(128,128,128,0.2)' } },
                        h('strong', null, `${p.precedentId} · ${p.allowedOperation}`),
                        h('div', { className: 'cr-muted' }, p.rulingText),
                      ),
                    ),
                    activeDoc.linkedCases.map((c) =>
                      h(
                        'div',
                        { key: c.caseId, style: { padding: '6px 0', borderTop: '1px dashed rgba(128,128,128,0.2)' } },
                        h('strong', null, `${c.caseId} [${c.status}]`),
                        h('div', { className: 'cr-muted' }, `${c.intent} · ${c.diffRef}`),
                      ),
                    ),
                  ),
              ),
          ),
        activePrecedent &&
          h(
            'div',
            { className: 'cr-card' },
            h(
              'div',
              { className: 'cr-card-title' },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                h('span', { className: 'cr-badge cr-badge-amber' }, `判例法 · ${activePrecedent.precedentId}`),
                h('span', null, `${activePrecedent.targetObject} (${activePrecedent.allowedOperation})`),
                h(
                  'span',
                  { className: `cr-badge ${activePrecedent.revoked ? 'cr-badge-red' : 'cr-badge-green'}` },
                  activePrecedent.revoked ? '已撤销' : `剩余额度 ${activePrecedent.maxUses - activePrecedent.usedCount}/${activePrecedent.maxUses}`,
                ),
              ),
              h(
                'div',
                { style: { display: 'flex', gap: '6px' } },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'cr-btn cr-btn-xs',
                    onClick: () =>
                      openPromptDialog({
                        mode: 'ask',
                        targetLabel: `判例 ${activePrecedent.precedentId}`,
                        anchorContext: `判例 ID：\`${activePrecedent.precedentId}\`\n目标对象：\`${activePrecedent.targetObject}\`\n裁决说明：${activePrecedent.rulingText}`,
                        initialText: `请评估判例「${activePrecedent.precedentId}」的适用边界、当前已用额度 (${activePrecedent.usedCount}/${activePrecedent.maxUses})，以及是否应升格为正式规范条款：`,
                      }),
                  },
                  '💬 对此判例提问',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'cr-btn cr-btn-xs cr-btn-amber',
                    onClick: () =>
                      openPromptDialog({
                        mode: 'revise',
                        targetLabel: `升格判例 ${activePrecedent.precedentId}`,
                        anchorContext: `判例 ID：\`${activePrecedent.precedentId}\`\n目标对象：\`${activePrecedent.targetObject}\`\n关联案例：${activePrecedent.caseIds.join(', ')}\n裁决说明：${activePrecedent.rulingText}`,
                        initialText: `请将判例「${activePrecedent.precedentId}」升格沉淀为正式规范条款，并在提案中包含案例编号供溯源：`,
                      }),
                  },
                  '✨ 要求 Spec 升格为规范',
                ),
              ),
            ),
            h('p', null, h('strong', null, '裁决规则：'), activePrecedent.rulingText),
            h(
              'div',
              { className: 'cr-muted', style: { fontSize: '12px', marginBottom: '10px' } },
              `关联案例：${activePrecedent.caseIds.join(', ') || '无'} · 有效期：${formatIsoShort(activePrecedent.validFrom)} ~ ${formatIsoShort(activePrecedent.validUntil)} · 授权来源：${JSON.stringify(activePrecedent.decisionSource)}`,
            ),
            editingPrecedentId === activePrecedent.precedentId
              ? h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                  h('textarea', {
                    className: 'cr-textarea',
                    value: editingRulingText,
                    onChange: (e: any) => setEditingRulingText(e.target.value),
                  }),
                  h(
                    'div',
                    { style: { display: 'flex', gap: '6px' } },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'cr-btn cr-btn-xs cr-btn-primary',
                        disabled: busy,
                        onClick: () =>
                          void handlePrecedentAction(
                            activePrecedent.precedentId,
                            'update_ruling',
                            editingRulingText,
                          ),
                      },
                      '保存判例说明',
                    ),
                    h(
                      'button',
                      { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => setEditingPrecedentId(null) },
                      '取消',
                    ),
                  ),
                )
              : h(
                  'div',
                  { style: { display: 'flex', gap: '8px' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'cr-btn cr-btn-xs',
                      disabled: busy,
                      onClick: () => {
                        setEditingPrecedentId(activePrecedent.precedentId)
                        setEditingRulingText(activePrecedent.rulingText)
                      },
                    },
                    '✏️ 修改裁决说明',
                  ),
                  !activePrecedent.revoked &&
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'cr-btn cr-btn-xs cr-btn-danger',
                        disabled: busy,
                        onClick: () => void handlePrecedentAction(activePrecedent.precedentId, 'revoke'),
                      },
                      '撤销此判例',
                    ),
                ),
          ),
        activeCase &&
          h(
            'div',
            { className: 'cr-card' },
            h(
              'div',
              { className: 'cr-card-title' },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                h('span', { className: 'cr-badge cr-badge-blue' }, `审计案例 · ${activeCase.caseId}`),
                h('span', { className: 'cr-badge' }, activeCase.status),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'cr-btn cr-btn-xs',
                  onClick: () =>
                    openPromptDialog({
                      mode: 'ask',
                      targetLabel: `案例 ${activeCase.caseId}`,
                      anchorContext: `案例：\`${activeCase.caseId}\` (${activeCase.status})\n意图：${activeCase.intent}\n差异引用：${activeCase.diffRef}\n锚点：${JSON.stringify(activeCase.anchors)}`,
                      initialText: `请分析审计案例「${activeCase.caseId}」是否需要补充规范条款或建立判例：`,
                    }),
                },
                '💬 对此案例提问',
              ),
            ),
            h('p', null, h('strong', null, '意图：'), activeCase.intent),
            h('div', { className: 'cr-muted', style: { marginBottom: '10px' } }, `Diff 引用：${activeCase.diffRef} · 锚点：${JSON.stringify(activeCase.anchors)}`),
            activeCase.graduatedClauseRef &&
              h('div', { className: 'cr-badge cr-badge-green', style: { marginBottom: '10px' } }, `已升格条款：${activeCase.graduatedClauseRef} (${activeCase.graduatedProposalId ?? ''})`),
            h('strong', null, '事件时间线'),
            activeCase.timeline.map((ev, i) =>
              h(
                'div',
                { key: i, className: 'cr-muted', style: { padding: '4px 0', borderTop: '1px dashed rgba(128,128,128,0.18)', fontSize: '12px' } },
                `${formatIsoShort(ev.createdAt)} · ${ev.eventType} · ${JSON.stringify(ev.detail)}`,
              ),
            ),
          ),
        !activeDoc &&
          !activePrecedent &&
          !activeCase &&
          h('div', { className: 'cr-card cr-muted' }, '请在左侧选择一项规范文档、判例或审计案例查看正文、完整历史溯源，或直接提问与修订。'),
      ),
    ),
    // Ask / Spec Revise Modal
    promptModal &&
      h(
        'div',
        {
          className: 'cr-modal-backdrop',
          onClick: (e: any) => {
            if (e.target === e.currentTarget) setPromptModal(null)
          },
        },
        h(
          'div',
          { className: 'cr-modal' },
          h(
            'div',
            { className: 'cr-card-title' },
            h('span', null, promptModal.mode === 'ask' ? `对「${promptModal.targetLabel}」提问` : `要求 Spec 修订「${promptModal.targetLabel}」`),
            h('button', { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => setPromptModal(null) }, '关闭 (Esc)'),
          ),
          h(
            'pre',
            { style: { margin: '0 0 10px', padding: '8px', background: 'var(--dsw-alias-bg-layer2, rgba(128,128,128,0.08))', borderRadius: '8px', fontSize: '11px', whiteSpace: 'pre-wrap' } },
            promptModal.anchorContext,
          ),
          h('textarea', {
            className: 'cr-textarea',
            style: { minHeight: '110px', marginBottom: '10px' },
            placeholder: `输入内容（${primaryModifierLabel()}+Enter 发送，Esc 关闭）...`,
            value: promptText,
            onChange: (e: any) => setPromptText(e.target.value),
            onKeyDown: (e: any) => {
              if (isPrimarySubmitShortcut(e)) {
                e.preventDefault()
                void handleSendPrompt()
              }
            },
          }),
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
            h('button', { type: 'button', className: 'cr-btn', onClick: () => setPromptModal(null) }, '取消'),
            h(
              'button',
              {
                type: 'button',
                className: 'cr-btn cr-btn-primary',
                disabled: busy || !promptText.trim(),
                onClick: () => void handleSendPrompt(),
              },
              '发送到当前会话',
            ),
          ),
        ),
      ),
    // New Archive Document Modal
    newDocOpen &&
      h(
        'div',
        {
          className: 'cr-modal-backdrop',
          onClick: (e: any) => {
            if (e.target === e.currentTarget) setNewDocOpen(false)
          },
        },
        h(
          'div',
          { className: 'cr-modal' },
          h(
            'div',
            { className: 'cr-card-title' },
            h('span', null, '新建可溯源规范档案'),
            h('button', { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => setNewDocOpen(false) }, '关闭 (Esc)'),
          ),
          h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '8px' } },
            h(
              'select',
              {
                className: 'cr-select',
                value: newCat,
                onChange: (e: any) => {
                  const cat = e.target.value as ArchiveCategoryDto
                  setNewCat(cat)
                  if (cat === 'software_spec') setNewPath('specs/software-spec.md')
                  else if (cat === 'dev_spec') setNewPath('docs/dev-standards.md')
                  else if (cat === 'precedent_doc') setNewPath('docs/precedents.md')
                  else setNewPath('GOVERNANCE.md')
                },
              },
              h('option', { value: 'software_spec' }, '软件规范'),
              h('option', { value: 'dev_spec' }, '开发规范'),
              h('option', { value: 'precedent_doc' }, '判例法文档'),
              h('option', { value: 'governance_doc' }, '治理文档'),
            ),
            h('input', {
              type: 'text',
              className: 'cr-input',
              placeholder: '工作区相对路径，如 specs/software-spec.md',
              value: newPath,
              onChange: (e: any) => setNewPath(e.target.value),
            }),
          ),
          h('input', {
            type: 'text',
            className: 'cr-input',
            style: { width: '100%', marginBottom: '8px' },
            placeholder: '标题（可选，留空自动从一级标题推断）',
            value: newTitle,
            onChange: (e: any) => setNewTitle(e.target.value),
          }),
          h('textarea', {
            className: 'cr-textarea',
            style: { minHeight: '160px', fontFamily: 'monospace', fontSize: '12px', marginBottom: '8px' },
            value: newContent,
            onChange: (e: any) => setNewContent(e.target.value),
          }),
          h('input', {
            type: 'text',
            className: 'cr-input',
            style: { width: '100%', marginBottom: '8px' },
            placeholder: '创建原因 / 溯源依据...',
            value: newRationale,
            onChange: (e: any) => setNewRationale(e.target.value),
          }),
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '12px' } },
            h('input', {
              type: 'checkbox',
              checked: newProtect,
              onChange: (e: any) => setNewProtect(Boolean(e.target.checked)),
            }),
            h('span', null, '纳入 .dsh/spec-dev-drift.json 并开启人工审批保护'),
          ),
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
            h(
              'button',
              {
                type: 'button',
                className: 'cr-btn cr-btn-primary',
                disabled: busy || !newPath.trim(),
                onClick: () => void handleCreateNewDoc('propose'),
              },
              '创建并提交「审阅」',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'cr-btn cr-btn-green',
                disabled: busy || !newPath.trim(),
                onClick: () => void handleCreateNewDoc('apply_now'),
              },
              '直接创建并记录溯源',
            ),
          ),
        ),
      ),
  )
}
