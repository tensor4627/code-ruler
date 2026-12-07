import {
  fetchArchives,
  postArchivePrecedent,
  postArchiveSave,
  resolveClientSessionCwd,
  sendPromptToSession,
  type ArchiveCaseDto,
  type ArchiveCategoryDto,
  type ArchiveDocDetailDto,
  type ArchiveDocSummaryDto,
  type ArchivePrecedentDto,
  type ArchivesResponseDto,
} from './api.ts'
import {
  EditIcon,
  ListTreeIcon,
  LockIcon,
  MessageIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  XIcon,
} from './icons.ts'
import { isMarkdownReviewPath } from './markdown-revision-preview.ts'
import { parseSafeMarkdown, SafeMarkdownView } from './markdown-view.ts'
import { formatIsoShort, h, isPrimarySubmitShortcut, primaryModifierLabel, React, type ClientContext } from './runtime.ts'
import { SegmentedControl } from './segmented-control.ts'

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

function caseStatusLabel(status: string): string {
  switch (status) {
    case 'GRADUATED':
      return '已升格为规范'
    case 'OBSERVING':
      return '观察中'
    case 'EXEMPT':
      return '已豁免'
    default:
      return status
  }
}

function caseEventLabel(eventType: string): string {
  switch (eventType) {
    case 'CASE_CREATED':
    case 'created':
      return '创建案例'
    case 'PRECEDENT_GRANTED':
    case 'precedent_granted':
      return '授予判例豁免'
    case 'PRECEDENT_USED':
    case 'precedent_used':
      return '命中判例'
    case 'GRADUATED':
    case 'graduated':
      return '升格为正式规范'
    case 'REVOKED':
    case 'revoked':
      return '撤销判例'
    default:
      return eventType
  }
}

function archiveRevisionLabel(state: string): string {
  switch (state) {
    case 'applied':
      return '已生效'
    case 'approved':
      return '已批准'
    case 'applying':
      return '正在应用'
    case 'pending_review':
      return '待审阅'
    case 'returned':
      return '已退回'
    case 'rejected':
      return '已拒绝'
    case 'draft':
      return '草稿'
    case 'superseded':
      return '已被新版本取代'
    case 'baseline_changed':
      return '基线冲突'
    default:
      return state
  }
}

function historyStateLabel(state: string, applyStatus?: string | null): string {
  if (state === 'apply_conflict' || applyStatus === 'conflict') return '应用冲突'
  const base = archiveRevisionLabel(state)
  if (!applyStatus || applyStatus === state) return base
  if (applyStatus === 'applied' || applyStatus === 'committed') return '已生效'
  if (applyStatus === 'failed') return `${base} · 应用失败`
  if (applyStatus === 'applying') return `${base} · 正在应用`
  return `${base} · ${applyStatus}`
}

function decisionLabel(decision: string | null): string {
  switch (decision) {
    case 'approved':
    case 'approve':
      return '已批准'
    case 'returned':
    case 'return':
      return '已退回'
    case 'rejected':
    case 'reject':
      return '已拒绝'
    default:
      return decision ?? '待决策'
  }
}

function documentEditFields(doc: ArchiveDocDetailDto) {
  return {
    title: doc.title,
    category: doc.category,
    content: doc.content ?? '',
    rationale: '',
    inSpecFiles: doc.inSpecFiles,
    protected: doc.protected,
  }
}

type ArchiveEditFields = ReturnType<typeof documentEditFields>

type SelectedArchiveItem =
  | { readonly kind: 'doc'; readonly path: string }
  | { readonly kind: 'precedent'; readonly precedentId: string }
  | { readonly kind: 'case'; readonly caseId: string }

function selectedDocumentPath(item: SelectedArchiveItem | null): string | undefined {
  return item?.kind === 'doc' ? item.path : undefined
}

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
  const [archiveSnapshot, setArchiveSnapshot] = React.useState<{ scope: string; data: ArchivesResponseDto } | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [notice, setNotice] = React.useState<{ readonly text: string; readonly fallbackPrompt?: string; readonly sent?: boolean } | null>(null)

  const [highlightLine, setHighlightLine] = React.useState<number | null>(null)
  const [activeTocLine, setActiveTocLine] = React.useState<number | null>(null)
  const [tocOpen, setTocOpen] = React.useState(true)
  const [railOpen, setRailOpen] = React.useState(false)
  const [copiedFallback, setCopiedFallback] = React.useState(false)
  const [docViewMode, setDocViewMode] = React.useState<'rendered' | 'source'>('rendered')
  const [editSplitPreview, setEditSplitPreview] = React.useState(false)
  const [rightTab, setRightTab] = React.useState<'content' | 'edit' | 'history'>('content')
  const [editDrafts, setEditDrafts] = React.useState<Record<string, ArchiveEditFields>>({})
  const archiveMainRef = React.useRef<HTMLDivElement | null>(null)
  const modalRef = React.useRef<HTMLDivElement | null>(null)
  const modalReturnFocusRef = React.useRef<HTMLElement | null>(null)

  const [promptModal, setPromptModal] = React.useState<PromptModalState | null>(null)
  const [promptText, setPromptText] = React.useState('')

  const [newDocOpen, setNewDocOpen] = React.useState(false)
  const [newPath, setNewPath] = React.useState('specs/software-spec.md')
  const [newCat, setNewCat] = React.useState<ArchiveCategoryDto>('software_spec')
  const [newTitle, setNewTitle] = React.useState('')
  const [newContent, setNewContent] = React.useState('')
  const [newRationale, setNewRationale] = React.useState('')
  const [newProtect, setNewProtect] = React.useState(true)

  const [editingPrecedentId, setEditingPrecedentId] = React.useState<string | null>(null)
  const [editingRulingText, setEditingRulingText] = React.useState('')

  const activeProjectRoot = overrideProjectRoot || detectedCwd || undefined
  const archiveScope = JSON.stringify([sessionId, activeProjectRoot])
  const data = archiveSnapshot?.scope === archiveScope ? archiveSnapshot.data : null
  const activeDoc = selection?.kind === 'doc' && data?.activeDocument?.path === selection.path
    ? data.activeDocument
    : null
  const markdownSource = activeDoc && rightTab === 'content' && isMarkdownReviewPath(activeDoc.path)
    ? activeDoc.content
    : null
  const markdown = React.useMemo(
    () => markdownSource === null ? null : parseSafeMarkdown(markdownSource, true),
    [markdownSource],
  )
  const outline = markdown?.headings ?? activeDoc?.outline
  const editKey = activeDoc ? JSON.stringify([data?.projectRoot ?? activeProjectRoot, activeDoc.path]) : null
  const editDraft = editKey ? editDrafts[editKey] : undefined
  const editFields = editDraft ?? (activeDoc ? documentEditFields(activeDoc) : null)
  const archiveView = React.useRef({ scope: archiveScope, selection, editDraft })
  const mounted = React.useRef(false)
  const latestRequest = React.useRef(0)
  const foregroundRequest = React.useRef<number | null>(null)
  React.useLayoutEffect(() => {
    archiveView.current.scope = archiveScope
    archiveView.current.editDraft = editDraft
  }, [archiveScope, editDraft])
  const selectItem = React.useCallback((item: SelectedArchiveItem | null) => {
    archiveView.current.selection = item
    setSelection(item)
    setActiveTocLine(null)
  }, [])

  const loadArchives = React.useCallback(
    async (docPath?: string, silent = false) => {
      if (!mounted.current || archiveView.current.scope !== archiveScope) return
      if (silent && foregroundRequest.current !== null) return
      const requestId = ++latestRequest.current
      const isCurrent = () => latestRequest.current === requestId && archiveView.current.scope === archiveScope
      if (!silent) {
        foregroundRequest.current = requestId
        setLoading(true)
        setError(null)
      }
      try {
        const res = await fetchArchives({
          sessionId,
          projectRoot: activeProjectRoot,
          path: docPath,
        })
        if (!isCurrent()) return
        setArchiveSnapshot({ scope: archiveScope, data: res })
        setError(null)
        if (!archiveView.current.selection) {
          if (res.activeDocument) selectItem({ kind: 'doc', path: res.activeDocument.path })
          else if (res.precedents.length > 0) selectItem({ kind: 'precedent', precedentId: res.precedents[0].precedentId })
        }
      } catch (err) {
        if (isCurrent()) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (isCurrent() && foregroundRequest.current === requestId) {
          foregroundRequest.current = null
          setLoading(false)
        }
      }
    },
    [sessionId, activeProjectRoot, archiveScope, selectItem],
  )

  React.useEffect(() => {
    mounted.current = true
    selectItem(null)
    void loadArchives()
    return () => {
      mounted.current = false
      latestRequest.current += 1
      foregroundRequest.current = null
    }
  }, [loadArchives, selectItem])

  React.useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadArchives(selectedDocumentPath(archiveView.current.selection), true)
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [loadArchives])

  React.useEffect(() => {
    if (!promptModal && !newDocOpen) return
    modalReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPromptModal(null)
        setNewDocOpen(false)
        return
      }
      if (e.key !== 'Tab' || !modalRef.current) return
      const focusables = Array.from(
        modalRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'),
      )
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      modalReturnFocusRef.current?.focus({ preventScroll: true })
      modalReturnFocusRef.current = null
    }
  }, [promptModal, newDocOpen])

  React.useEffect(() => {
    if (rightTab !== 'content' || !outline?.length || typeof IntersectionObserver === 'undefined') return
    const root = archiveMainRef.current
    if (!root) return
    const targets = outline
      .map(({ line }) => root.querySelector<HTMLElement>(`#cr-doc-line-${line}`))
      .filter((element) => element !== null)
    if (targets.length === 0) return
    const visible = new Set<number>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const line = Number(entry.target.id.replace('cr-doc-line-', ''))
          if (!Number.isFinite(line)) continue
          if (entry.isIntersecting) visible.add(line)
          else visible.delete(line)
        }
        if (visible.size > 0) {
          setActiveTocLine(Math.min(...visible))
        }
      },
      { root, rootMargin: '0px 0px -65% 0px', threshold: 0 },
    )
    for (const element of targets) observer.observe(element)
    return () => observer.disconnect()
  }, [rightTab, outline, docViewMode])

  const updateEditFields = (patch: Partial<ArchiveEditFields>) => {
    if (!editKey || !editFields) return
    setEditDrafts((drafts) => ({
      ...drafts,
      [editKey]: { ...(drafts[editKey] ?? editFields), ...patch },
    }))
  }

  const openPromptDialog = (cfg: PromptModalState) => {
    setPromptModal(cfg)
    setPromptText(cfg.initialText)
  }

  const handleSendPrompt = async () => {
    if (!promptModal || !promptText.trim()) return
    const fullPrompt = [
      promptModal.mode === 'ask'
        ? `请基于 CodeRuler 档案条目回答以下问题：${promptModal.targetLabel}`
        : `请 Spec 角色按以下要求修订 CodeRuler 档案条目：${promptModal.targetLabel}`,
      promptModal.anchorContext,
      '',
      promptModal.mode === 'ask' ? '### 问题' : '### 修订要求',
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
          ? `已将关于「${promptModal.targetLabel}」的${promptModal.mode === 'ask' ? '提问' : '修订要求'}发送至当前会话。`
          : '当前会话暂不支持自动发送，请复制下方内容到对话中：',
        sent,
        ...(sent ? {} : { fallbackPrompt: fullPrompt }),
      })
    } finally {
      setBusy(false)
    }
  }

  const handleSaveExistingDoc = async (mode: 'propose' | 'apply_now') => {
    if (!activeDoc || !editKey || !editFields) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await postArchiveSave({
        sessionId,
        projectRoot: data?.projectRoot ?? activeProjectRoot,
        path: activeDoc.path,
        title: editFields.title,
        category: editFields.category,
        content: editFields.content,
        rationale: editFields.rationale.trim() || `在线更新 ${activeDoc.path}`,
        mode,
        registerInSpecFiles: editFields.inSpecFiles,
        protectWithApproval: editFields.protected,
      })
      if (editDraft) {
        setEditDrafts((drafts) => {
          if (drafts[editKey] !== editDraft) return drafts
          const remaining = { ...drafts }
          delete remaining[editKey]
          return remaining
        })
      }
      if (archiveView.current.scope !== archiveScope || selectedDocumentPath(archiveView.current.selection) !== activeDoc.path) return
      if (archiveView.current.editDraft === editDraft) setRightTab('content')
      setNotice({
        text:
          mode === 'propose'
            ? '已提交修订草案，可在「审阅」中查看并批准。'
            : `已直接更新 ${activeDoc.path} 并记入历史。`,
      })
      await loadArchives(activeDoc.path)
    } catch (err) {
      if (archiveView.current.scope === archiveScope) setError(err instanceof Error ? err.message : String(err))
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
        rationale: newRationale.trim() || '新建规范文档',
        mode,
        registerInSpecFiles: true,
        protectWithApproval: newProtect,
      })
      setNewDocOpen(false)
      if (archiveView.current.scope !== archiveScope) return
      selectItem({ kind: 'doc', path: res.detail?.path ?? newPath.trim() })
      setNotice({
        text:
          mode === 'propose'
            ? '已创建草案并提交至「审阅」。'
            : `已新建 ${res.detail?.path ?? newPath.trim()}。`,
      })
      await loadArchives(res.detail?.path ?? newPath.trim())
    } catch (err) {
      if (archiveView.current.scope === archiveScope) setError(err instanceof Error ? err.message : String(err))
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
      await loadArchives(selectedDocumentPath(archiveView.current.selection))
    } catch (err) {
      if (archiveView.current.scope === archiveScope) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const q = search.trim().toLowerCase()
  const filteredDocs = React.useMemo(
    () =>
      (data?.documents ?? []).filter((d: ArchiveDocSummaryDto) => {
        if (filterCat === 'precedents') return false
        if (filterCat !== 'all' && d.category !== filterCat) return false
        if (!q) return true
        return (
          d.path.toLowerCase().includes(q) ||
          d.title.toLowerCase().includes(q) ||
          CATEGORY_LABELS[d.category].includes(q)
        )
      }),
    [data?.documents, filterCat, q],
  )
  const showStructuredCases = filterCat === 'all' || filterCat === 'precedents'
  const filteredPrecedents = React.useMemo(
    () =>
      showStructuredCases
        ? (data?.precedents ?? []).filter(
            (p) =>
              !q ||
              p.precedentId.toLowerCase().includes(q) ||
              p.rulingText.toLowerCase().includes(q) ||
              p.targetObject.toLowerCase().includes(q),
          )
        : [],
    [showStructuredCases, data?.precedents, q],
  )
  const filteredCases = React.useMemo(
    () =>
      showStructuredCases
        ? (data?.cases ?? []).filter(
            (c) =>
              !q ||
              c.caseId.toLowerCase().includes(q) ||
              c.intent.toLowerCase().includes(q) ||
              c.diffRef.toLowerCase().includes(q),
          )
        : [],
    [showStructuredCases, data?.cases, q],
  )

  const activePrecedent: ArchivePrecedentDto | null =
    selection?.kind === 'precedent'
      ? (data?.precedents ?? []).find((p) => p.precedentId === selection.precedentId) ?? null
      : null
  const activeCase: ArchiveCaseDto | null =
    selection?.kind === 'case'
      ? (data?.cases ?? []).find((c) => c.caseId === selection.caseId) ?? null
      : null

  const docLines = React.useMemo(
    () => activeDoc?.content?.split(/\r\n?|\n/) ?? [],
    [activeDoc?.content],
  )

  const totalEntries = (data?.documents.length ?? 0) + (data?.precedents.length ?? 0) + (data?.cases.length ?? 0)
  const totalPrecedentAndCases = (data?.precedents.length ?? 0) + (data?.cases.length ?? 0)
  const showProjectPicker = !detectedCwd && Boolean(data && data.knownProjects.length > 0)
  const hasToc = rightTab === 'content' && Boolean(outline?.length)

  return h(
    'div',
    { className: 'cr-archive-shell' },
    // Single Unified 44px Topbar
    h(
      'div',
      { className: 'cr-view-topbar' },
      h(
        'div',
        { className: 'cr-row-grow' },
        h(
          'button',
          {
            type: 'button',
            className: `cr-btn cr-btn-xs cr-archive-rail-toggle${railOpen ? ' cr-btn-primary' : ''}`,
            'aria-expanded': railOpen,
            onClick: () => setRailOpen((open) => !open),
          },
          h(ListTreeIcon, { size: 13 }),
          `列表 (${totalEntries})`,
        ),
        h(
          'div',
          { className: 'cr-tabs-scroll' },
          h(SegmentedControl<'all' | ArchiveCategoryDto | 'precedents'>, {
            label: '档案分类筛选',
            size: 'sm',
            value: filterCat,
            onChange: setFilterCat,
            options: [
              { value: 'all', label: `全部 (${totalEntries})` },
              { value: 'software_spec', label: '软件规范' },
              { value: 'dev_spec', label: '开发规范' },
              { value: 'precedent_doc', label: '判例文档' },
              { value: 'governance_doc', label: '治理' },
              { value: 'precedents', label: `判例库 (${totalPrecedentAndCases})` },
            ],
          }),
        ),
        showProjectPicker &&
          data &&
          h(
            'select',
            {
              className: 'cr-select',
              'aria-label': '选择项目',
              value: overrideProjectRoot || data.projectRoot || '',
              onChange: (e: any) => {
                latestRequest.current += 1
                selectItem(null)
                setHighlightLine(null)
                setOverrideProjectRoot(e.target.value)
              },
            },
            !data.projectRoot && h('option', { value: '' }, '选择项目…'),
            data.knownProjects.map((p) =>
              h('option', { key: p.projectId, value: p.projectRoot }, p.projectName),
            ),
          ),
      ),
      h(
        'div',
        { className: 'cr-row' },
        h(
          'div',
          { className: 'cr-search-box' },
          h(SearchIcon, { size: 13 }),
          h('input', {
            type: 'text',
            className: 'cr-input',
            placeholder: '搜索文档或判例…',
            value: search,
            onChange: (e: any) => setSearch(e.target.value),
          }),
        ),
        hasToc &&
          h(
            'button',
            {
              type: 'button',
              className: `cr-btn cr-btn-xs${tocOpen ? '' : ' cr-btn-ghost'}`,
              title: tocOpen ? '收起条款目录' : '展开条款目录',
              'aria-pressed': tocOpen,
              onClick: () => setTocOpen((open) => !open),
            },
            h(ListTreeIcon, { size: 13 }),
            '目录',
          ),
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn cr-btn-xs',
            disabled: loading || busy,
            onClick: () => void loadArchives(selectedDocumentPath(archiveView.current.selection)),
          },
          loading ? '加载中…' : '刷新',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn cr-btn-xs cr-btn-primary',
            onClick: () => {
              setNewPath('specs/software-spec.md')
              setNewCat('software_spec')
              setNewTitle('')
              setNewContent('# 软件规范\n\n## §1 目标与范围\n- 在此编写项目正式约定。\n')
              setNewRationale('')
              setNewDocOpen(true)
            },
          },
          h(PlusIcon, { size: 12 }),
          '新建',
        ),
      ),
    ),
    error &&
      h(
        'div',
        { className: 'cr-review-notice is-error', role: 'alert' },
        h('span', null, error),
        h(
          'div',
          { className: 'cr-row' },
          h('button', { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => void loadArchives(selectedDocumentPath(archiveView.current.selection)) }, '重试'),
          h('button', { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-ghost', onClick: () => setError(null) }, '关闭'),
        ),
      ),
    notice &&
      h(
        'div',
        { className: 'cr-review-notice cr-notice-col', role: 'status' },
        h(
          'div',
          { className: 'cr-row-between-wrap' },
          h('span', null, notice.text),
          h(
            'div',
            { className: 'cr-row' },
            notice.fallbackPrompt &&
              h(
                'button',
                {
                  type: 'button',
                  className: 'cr-btn cr-btn-xs',
                  onClick: () => {
                    if (typeof navigator !== 'undefined' && navigator.clipboard && notice.fallbackPrompt) {
                      void navigator.clipboard.writeText(notice.fallbackPrompt).then(() => {
                        setCopiedFallback(true)
                        window.setTimeout(() => setCopiedFallback(false), 1800)
                      })
                    }
                  },
                },
                copiedFallback ? '已复制' : '复制内容',
              ),
            openView &&
              notice.sent &&
              h(
                'button',
                { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-primary', onClick: () => openView('chat', '') },
                '切回对话',
              ),
            h('button', { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-ghost', onClick: () => setNotice(null) }, '关闭'),
          ),
        ),
        notice.fallbackPrompt && h('pre', { className: 'cr-copy-pre' }, notice.fallbackPrompt),
      ),
    // Split View
    h(
      'div',
      { className: `cr-split cr-archive-split${railOpen ? ' is-rail-open' : ''}` },
      h('div', { className: 'cr-archive-rail-backdrop', onClick: () => setRailOpen(false) }),
      // Left Registry Rail
      h(
        'div',
        { className: 'cr-left-rail' },
        filteredDocs.length > 0 && h('div', { className: 'cr-rail-section-label' }, `规范文档 (${filteredDocs.length})`),
        filteredDocs.map((doc) => {
          const isSelected = selection?.kind === 'doc' && selection.path === doc.path
          return h(
            'button',
            {
              key: doc.path,
              type: 'button',
              className: `cr-rail-item${isSelected ? ' is-active' : ''}`,
              onClick: () => {
                selectItem({ kind: 'doc', path: doc.path })
                setHighlightLine(null)
                setActiveTocLine(null)
                setRightTab('content')
                setRailOpen(false)
                void loadArchives(doc.path)
              },
            },
            h(
              'div',
              { className: 'cr-row-between' },
              h('span', { className: `cr-badge ${CATEGORY_BADGE_CLS[doc.category]}` }, CATEGORY_LABELS[doc.category]),
              doc.protected && h('span', { className: 'cr-badge cr-badge-amber', title: '修改前需人工审批' }, h(LockIcon, { size: 10 }), '受保护'),
            ),
            h('strong', { className: 'cr-rail-title' }, doc.title),
            h('div', { className: 'cr-muted cr-mono-meta cr-ellipsis' }, doc.path),
            h(
              'div',
              { className: 'cr-muted cr-rail-sub' },
              `${doc.lineCount} 行 · ${doc.revisionCount} 次修订${doc.pendingProposalId ? ' · 有待审变更' : ''}`,
            ),
          )
        }),
        filteredPrecedents.length > 0 && h('div', { className: 'cr-rail-section-label' }, `判例 (${filteredPrecedents.length})`),
        filteredPrecedents.map((p) => {
          const isSelected = selection?.kind === 'precedent' && selection.precedentId === p.precedentId
          return h(
            'button',
            {
              key: p.precedentId,
              type: 'button',
              className: `cr-rail-item${isSelected ? ' is-active' : ''}`,
              onClick: () => {
                selectItem({ kind: 'precedent', precedentId: p.precedentId })
                setRailOpen(false)
              },
            },
            h(
              'div',
              { className: 'cr-row-between' },
              h('span', { className: 'cr-badge cr-badge-amber' }, p.precedentId),
              h(
                'span',
                { className: `cr-badge ${p.revoked ? 'cr-badge-red' : p.usedCount >= p.maxUses ? 'cr-badge' : 'cr-badge-green'}` },
                p.revoked ? '已撤销' : `${p.usedCount}/${p.maxUses}`,
              ),
            ),
            h('strong', { className: 'cr-rail-title' }, p.targetObject),
            h('div', { className: 'cr-muted cr-rail-sub' }, p.rulingText),
          )
        }),
        filteredCases.length > 0 && h('div', { className: 'cr-rail-section-label' }, `审计案例 (${filteredCases.length})`),
        filteredCases.map((c) => {
          const isSelected = selection?.kind === 'case' && selection.caseId === c.caseId
          return h(
            'button',
            {
              key: c.caseId,
              type: 'button',
              className: `cr-rail-item${isSelected ? ' is-active' : ''}`,
              onClick: () => {
                selectItem({ kind: 'case', caseId: c.caseId })
                setRailOpen(false)
              },
            },
            h(
              'div',
              { className: 'cr-row-between' },
              h('span', { className: 'cr-badge' }, c.caseId),
              h('span', { className: `cr-badge ${c.status === 'GRADUATED' ? 'cr-badge-green' : 'cr-badge-amber'}` }, caseStatusLabel(c.status)),
            ),
            h('div', { className: 'cr-rail-title cr-ellipsis' }, c.intent),
          )
        }),
        !loading &&
          filteredDocs.length === 0 &&
          filteredPrecedents.length === 0 &&
          filteredCases.length === 0 &&
          h('div', { className: 'cr-muted cr-p-empty' }, '暂无匹配档案，可点击右上角「新建」添加规范。'),
      ),
      // Right Document / Precedent / Case Inspector
      h(
        'div',
        { className: 'cr-main-pane cr-archive-main', ref: archiveMainRef },
        loading && !activeDoc && !activePrecedent && !activeCase &&
          h(
            'div',
            { className: 'cr-card', style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h('div', { className: 'cr-skeleton', style: { width: '38%' } }),
            h('div', { className: 'cr-skeleton', style: { width: '80%' } }),
            h('div', { className: 'cr-skeleton', style: { width: '65%' } }),
          ),
        activeDoc &&
          h(
            'div',
            { key: activeDoc.path, className: 'cr-view-enter' },
            // Compact Document Header (No bulky card wrapper)
            h(
              'div',
              { className: 'cr-archive-header' },
              h(
                'div',
                { className: 'cr-stack-sm' },
                h(
                  'div',
                  { className: 'cr-row-wrap' },
                  h('span', { className: 'cr-doc-title' }, activeDoc.title),
                  h('span', { className: `cr-badge ${CATEGORY_BADGE_CLS[activeDoc.category]}` }, CATEGORY_LABELS[activeDoc.category]),
                  activeDoc.protected && h('span', { className: 'cr-badge cr-badge-amber' }, h(LockIcon, { size: 10 }), '受保护'),
                ),
                h(
                  'div',
                  { className: 'cr-muted cr-mono-meta' },
                  `${activeDoc.path} · ${activeDoc.lineCount} 行 · 更新于 ${formatIsoShort(activeDoc.updatedAt)}`,
                ),
              ),
              h(
                'div',
                { className: 'cr-row-wrap' },
                h(SegmentedControl<'content' | 'edit' | 'history'>, {
                  label: '文档视图',
                  size: 'sm',
                  value: rightTab,
                  onChange: setRightTab,
                  options: [
                    { value: 'content', label: '正文' },
                    { value: 'edit', label: '编辑' },
                    { value: 'history', label: `历史 (${activeDoc.history.length})` },
                  ],
                }),
                rightTab === 'content' && isMarkdownReviewPath(activeDoc.path) && activeDoc.content !== null &&
                  h(SegmentedControl<'rendered' | 'source'>, {
                    label: '正文显示方式',
                    size: 'sm',
                    value: docViewMode,
                    onChange: setDocViewMode,
                    options: [
                      { value: 'rendered', label: '渲染' },
                      { value: 'source', label: '源码' },
                    ],
                  }),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'cr-btn cr-btn-xs',
                    onClick: () =>
                      openPromptDialog({
                        mode: 'ask',
                        targetLabel: activeDoc.title || activeDoc.path,
                        anchorContext: `文档：\`${activeDoc.path}\`（类别：${CATEGORY_LABELS[activeDoc.category]}，SHA256：${activeDoc.sha256 ?? '无'}）`,
                        initialText: `请解释「${activeDoc.path}」中的核心约束、边界条件，以及当前代码库是否完全符合。`,
                      }),
                  },
                  h(MessageIcon, { size: 12 }),
                  '提问',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'cr-btn cr-btn-xs cr-btn-amber',
                    onClick: () =>
                      openPromptDialog({
                        mode: 'revise',
                        targetLabel: activeDoc.title || activeDoc.path,
                        anchorContext: `文档：\`${activeDoc.path}\`（类别：${CATEGORY_LABELS[activeDoc.category]}，SHA256：${activeDoc.sha256 ?? '无'}）`,
                        initialText: `请补充或修订「${activeDoc.path}」的以下条款：\n- `,
                      }),
                  },
                  h(SparklesIcon, { size: 12 }),
                  '修订',
                ),
              ),
            ),
            activeDoc.pendingProposalId &&
              h(
                'div',
                { className: 'cr-banner-amber' },
                h('span', null, '此文档有待审阅的修改提案。'),
                openView &&
                  h(
                    'button',
                    { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-primary', onClick: () => openView('code-ruler-review', '') },
                    '前往审阅',
                  ),
              ),
            rightTab === 'content' &&
              h(
                'div',
                { key: 'content', className: `cr-archive-doc-grid cr-view-enter${hasToc && tocOpen ? '' : ' no-toc'}` },
                hasToc &&
                  tocOpen &&
                  outline &&
                  h(
                    'aside',
                    { className: 'cr-toc-rail', 'aria-label': '条款目录' },
                    h('div', { className: 'cr-toc-title' }, h('span', null, `条款目录 (${outline.length})`)),
                    h(
                      'div',
                      { className: 'cr-outline-list' },
                      outline.map((item, idx) =>
                        h(
                          'div',
                          {
                            key: `${item.line}-${idx}`,
                            className: `cr-outline-item${(activeTocLine ?? highlightLine) === item.line ? ' is-current' : ''}`,
                          },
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
                                minWidth: 0,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                fontSize: '12px',
                                paddingLeft: `${Math.min(2, item.level - 1) * 10}px`,
                                fontWeight: item.level === 1 ? 600 : 400,
                              },
                              title: item.heading,
                              onClick: () => {
                                const el = archiveMainRef.current?.querySelector<HTMLElement>(`#cr-doc-line-${item.line}`)
                                if (!el) return
                                setHighlightLine(item.line)
                                setActiveTocLine(item.line)
                                el.scrollIntoView({
                                  behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
                                  block: 'center',
                                })
                              },
                            },
                            item.heading,
                          ),
                          h(
                            'div',
                            { className: 'cr-outline-actions' },
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'cr-btn cr-btn-xs cr-btn-ghost cr-btn-icon',
                                title: '针对此条款提问',
                                'aria-label': `针对 ${item.heading} 提问`,
                                onClick: () => {
                                  const excerpt = docLines.slice(Math.max(0, item.line - 1), item.line + 5).join('\n')
                                  openPromptDialog({
                                    mode: 'ask',
                                    targetLabel: item.heading,
                                    anchorContext: `文件：\`${activeDoc.path}\` 第 ${item.line} 行\nSHA256：${activeDoc.sha256 ?? '无'}\n章节：${item.heading}\n\`\`\`\n${excerpt}\n\`\`\``,
                                    initialText: `关于条款「${item.heading}」，请说明其验收标准与潜在冲突点：`,
                                  })
                                },
                              },
                              h(MessageIcon, { size: 12 }),
                            ),
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'cr-btn cr-btn-xs cr-btn-ghost cr-btn-icon',
                                title: '要求修订此条款',
                                'aria-label': `要求修订 ${item.heading}`,
                                onClick: () => {
                                  const excerpt = docLines.slice(Math.max(0, item.line - 1), item.line + 6).join('\n')
                                  openPromptDialog({
                                    mode: 'revise',
                                    targetLabel: item.heading,
                                    anchorContext: `文件：\`${activeDoc.path}\` 第 ${item.line} 行\nSHA256：${activeDoc.sha256 ?? '无'}\n章节：${item.heading}\n\`\`\`\n${excerpt}\n\`\`\``,
                                    initialText: `请修订条款「${item.heading}」：\n- `,
                                  })
                                },
                              },
                              h(EditIcon, { size: 12 }),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                activeDoc.content === null
                  ? h('div', { className: 'cr-card cr-muted' }, '该文档尚未写入磁盘，请切换到「编辑」或先在审阅中批准提案。')
                  : markdown && docViewMode === 'rendered'
                    ? h(SafeMarkdownView, {
                        source: activeDoc.content,
                        parsed: markdown,
                        highlightLine,
                      })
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
            rightTab === 'edit' && editFields &&
              h(
                'div',
                { key: 'edit', className: 'cr-card cr-view-enter' },
                h(
                  'div',
                  { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '10px', alignItems: 'center' } },
                  h('input', {
                    type: 'text',
                    className: 'cr-input',
                    style: { flex: '2 1 200px' },
                    placeholder: '文档标题',
                    value: editFields.title,
                    onChange: (e: any) => updateEditFields({ title: e.target.value }),
                  }),
                  h(
                    'select',
                    {
                      className: 'cr-select',
                      style: { flex: '1 1 120px' },
                      value: editFields.category,
                      onChange: (e: any) => updateEditFields({ category: e.target.value as ArchiveCategoryDto }),
                    },
                    h('option', { value: 'software_spec' }, '软件规范'),
                    h('option', { value: 'dev_spec' }, '开发规范'),
                    h('option', { value: 'precedent_doc' }, '判例法文档'),
                    h('option', { value: 'governance_doc' }, '治理文档'),
                  ),
                  isMarkdownReviewPath(activeDoc.path) &&
                    h(
                      'button',
                      {
                        type: 'button',
                        className: `cr-btn cr-btn-xs${editSplitPreview ? ' cr-btn-primary' : ''}`,
                        'aria-pressed': editSplitPreview,
                        onClick: () => setEditSplitPreview((v) => !v),
                      },
                      editSplitPreview ? '关闭预览' : '分屏预览',
                    ),
                ),
                isMarkdownReviewPath(activeDoc.path) && editSplitPreview
                  ? h(
                      'div',
                      { className: 'cr-archive-edit-split' },
                      h('textarea', {
                        className: 'cr-textarea',
                        style: { minHeight: '360px', fontFamily: 'var(--cr-font-mono)', fontSize: '12px' },
                        value: editFields.content,
                        onChange: (e: any) => updateEditFields({ content: e.target.value }),
                      }),
                      h(SafeMarkdownView, { source: editFields.content || '_空白文档_' }),
                    )
                  : h('textarea', {
                      className: 'cr-textarea',
                      style: { minHeight: '360px', fontFamily: 'var(--cr-font-mono)', fontSize: '12px', marginBottom: '10px' },
                      value: editFields.content,
                      onChange: (e: any) => updateEditFields({ content: e.target.value }),
                    }),
                h('input', {
                  type: 'text',
                  className: 'cr-input',
                  style: { width: '100%', marginBottom: '10px' },
                  placeholder: '本次修改说明（可选）…',
                  value: editFields.rationale,
                  onChange: (e: any) => updateEditFields({ rationale: e.target.value }),
                }),
                h(
                  'div',
                  { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' } },
                  h(
                    'div',
                    { style: { display: 'flex', gap: '14px', flexWrap: 'wrap', fontSize: '12px' } },
                    h(
                      'label',
                      { style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' } },
                      h('input', {
                        type: 'checkbox',
                        checked: editFields.inSpecFiles,
                        onChange: (e: any) => updateEditFields({ inSpecFiles: Boolean(e.target.checked) }),
                      }),
                      h('span', null, '纳入项目正式规范'),
                    ),
                    h(
                      'label',
                      { style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' } },
                      h('input', {
                        type: 'checkbox',
                        checked: editFields.protected,
                        onChange: (e: any) => updateEditFields({ protected: Boolean(e.target.checked) }),
                      }),
                      h('span', null, '修改前需人工审批'),
                    ),
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', gap: '8px' } },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'cr-btn',
                        disabled: busy,
                        onClick: () => void handleSaveExistingDoc('apply_now'),
                      },
                      '直接生效',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'cr-btn cr-btn-primary',
                        disabled: busy,
                        onClick: () => void handleSaveExistingDoc('propose'),
                      },
                      '提交审阅',
                    ),
                  ),
                ),
              ),
            rightTab === 'history' &&
              h(
                'div',
                { key: 'history', className: 'cr-view-enter' },
                h(
                  'div',
                  { className: 'cr-card' },
                  h('div', { className: 'cr-card-title' }, h('span', null, '修订与审批历史')),
                  activeDoc.history.length === 0
                    ? h('div', { className: 'cr-muted' }, '尚无修订记录，提交变更后将自动留存版本时间线。')
                    : h(
                        'div',
                        { className: 'cr-table-wrap' },
                        h(
                          'table',
                          { className: 'cr-table' },
                          h(
                            'thead',
                            null,
                            h(
                              'tr',
                              null,
                              h('th', null, '提案版本'),
                              h('th', null, '变更说明'),
                              h('th', null, '状态'),
                              h('th', null, '审批结果与来源'),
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
                                h(
                                  'td',
                                  { style: { fontFamily: 'var(--cr-font-mono)', overflowWrap: 'anywhere' } },
                                  `${item.proposalId}@v${item.revision}`,
                                  item.shortCode && h('div', { className: 'cr-muted' }, `#${item.shortCode}`),
                                ),
                                h(
                                  'td',
                                  null,
                                  h('div', null, h('strong', null, item.title)),
                                  h('div', { className: 'cr-muted' }, item.rationale),
                                ),
                                h('td', null, h('span', { className: 'cr-badge' }, historyStateLabel(item.state, item.applyStatus))),
                                h(
                                  'td',
                                  { style: { overflowWrap: 'anywhere' } },
                                  decisionLabel(item.decision),
                                  item.decision && h('div', { className: 'cr-muted', style: { fontSize: '11.5px' } }, String(item.decisionSource?.kind ?? 'manual')),
                                ),
                                h('td', { className: 'cr-muted' }, formatIsoShort(item.decidedAt ?? item.createdAt)),
                              ),
                            ),
                          ),
                        ),
                      ),
                  h(
                    'details',
                    { className: 'cr-tech-details' },
                    h('summary', null, '文件校验信息'),
                    h('div', { className: 'cr-tech-details-body' }, `路径：${activeDoc.path}\nSHA256：${activeDoc.sha256 ?? '未写入磁盘'}`),
                  ),
                ),
                (activeDoc.linkedCases.length > 0 || activeDoc.linkedPrecedents.length > 0) &&
                  h(
                    'div',
                    { className: 'cr-card' },
                    h('div', { className: 'cr-card-title' }, h('span', null, `关联判例 (${activeDoc.linkedPrecedents.length}) 与案例 (${activeDoc.linkedCases.length})`)),
                    activeDoc.linkedPrecedents.map((p) =>
                      h(
                        'div',
                        { key: p.precedentId, style: { padding: '8px 0', borderTop: '1px solid var(--cr-border)' } },
                        h('strong', null, `${p.precedentId} · ${p.allowedOperation}`),
                        h('div', { className: 'cr-muted' }, p.rulingText),
                      ),
                    ),
                    activeDoc.linkedCases.map((c) =>
                      h(
                        'div',
                        { key: c.caseId, style: { padding: '8px 0', borderTop: '1px solid var(--cr-border)' } },
                        h('strong', null, `${c.caseId} · ${caseStatusLabel(c.status)}`),
                        h('div', { className: 'cr-muted' }, `${c.intent} · ${c.diffRef}`),
                      ),
                    ),
                  ),
              ),
          ),
        activePrecedent &&
          h(
            'div',
            { key: activePrecedent.precedentId, className: 'cr-card cr-view-enter' },
            h(
              'div',
              { className: 'cr-card-title' },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                h('span', { className: 'cr-badge cr-badge-amber' }, `判例 ${activePrecedent.precedentId}`),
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
                        anchorContext: `判例：\`${activePrecedent.precedentId}\`\n目标对象：\`${activePrecedent.targetObject}\`\n裁决说明：${activePrecedent.rulingText}`,
                        initialText: `请评估判例「${activePrecedent.precedentId}」的适用边界、当前已用额度 (${activePrecedent.usedCount}/${activePrecedent.maxUses})，以及是否应升格为正式规范条款：`,
                      }),
                  },
                  h(MessageIcon, { size: 12 }),
                  '提问',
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
                        anchorContext: `判例：\`${activePrecedent.precedentId}\`\n目标对象：\`${activePrecedent.targetObject}\`\n关联案例：${activePrecedent.caseIds.join(', ') || '无'}\n裁决说明：${activePrecedent.rulingText}`,
                        initialText: `请将判例「${activePrecedent.precedentId}」升格为正式规范条款，并在提案中包含案例编号供溯源：`,
                      }),
                  },
                  h(SparklesIcon, { size: 12 }),
                  '升格为规范',
                ),
              ),
            ),
            h('p', { style: { margin: '0 0 8px' } }, h('strong', null, '裁决规则：'), activePrecedent.rulingText),
            !activePrecedent.revoked && activePrecedent.maxUses > 0 &&
              (() => {
                const remain = Math.max(0, activePrecedent.maxUses - activePrecedent.usedCount)
                const pct = Math.round((remain / activePrecedent.maxUses) * 100)
                const cls = remain === 0 ? ' is-exhausted' : pct <= 35 ? ' is-warn' : ''
                return h(
                  'div',
                  { className: 'cr-quota-bar', title: `剩余额度 ${remain}/${activePrecedent.maxUses}` },
                  h('div', { className: `cr-quota-fill${cls}`, style: { width: `${pct}%` } }),
                )
              })(),
            h(
              'div',
              { className: 'cr-muted', style: { fontSize: '12px', marginBottom: '10px' } },
              `关联案例：${activePrecedent.caseIds.join(', ') || '无'} · 有效期：${formatIsoShort(activePrecedent.validFrom)} ~ ${formatIsoShort(activePrecedent.validUntil)}`,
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
                        onClick: () => void handlePrecedentAction(activePrecedent.precedentId, 'update_ruling', editingRulingText),
                      },
                      '保存',
                    ),
                    h('button', { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => setEditingPrecedentId(null) }, '取消'),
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
                    h(EditIcon, { size: 12 }),
                    '修改说明',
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
                      '撤销判例',
                    ),
                ),
            h(
              'details',
              { className: 'cr-tech-details' },
              h('summary', null, '授权详情'),
              h('div', { className: 'cr-tech-details-body' }, JSON.stringify(activePrecedent.decisionSource, null, 2)),
            ),
          ),
        activeCase &&
          h(
            'div',
            { key: activeCase.caseId, className: 'cr-card cr-view-enter' },
            h(
              'div',
              { className: 'cr-card-title' },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                h('span', { className: 'cr-badge cr-badge-blue' }, `案例 ${activeCase.caseId}`),
                h('span', { className: `cr-badge ${activeCase.status === 'GRADUATED' ? 'cr-badge-green' : 'cr-badge-amber'}` }, caseStatusLabel(activeCase.status)),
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
                      initialText: `请分析案例「${activeCase.caseId}」是否需要补充规范条款或建立判例：`,
                    }),
                },
                h(MessageIcon, { size: 12 }),
                '提问',
              ),
            ),
            h('p', { style: { margin: '0 0 8px' } }, h('strong', null, '意图：'), activeCase.intent),
            h('div', { className: 'cr-muted', style: { marginBottom: '10px' } }, `变更引用：${activeCase.diffRef}`),
            activeCase.graduatedClauseRef &&
              h(
                'div',
                { className: 'cr-badge cr-badge-green', style: { marginBottom: '10px' } },
                `已升格条款：${activeCase.graduatedClauseRef}${activeCase.graduatedProposalId ? ` (${activeCase.graduatedProposalId})` : ''}`,
              ),
            h('div', { style: { fontWeight: 600, fontSize: '12px', marginBottom: '6px' } }, '记录时间线'),
            activeCase.timeline.map((ev, i) =>
              h(
                'div',
                { key: i, className: 'cr-muted', style: { padding: '6px 0', borderTop: '1px solid var(--cr-border)', fontSize: '12px' } },
                `${formatIsoShort(ev.createdAt)} · ${caseEventLabel(ev.eventType)}`,
              ),
            ),
            h(
              'details',
              { className: 'cr-tech-details' },
              h('summary', null, '锚点与原始事件'),
              h('div', { className: 'cr-tech-details-body' }, JSON.stringify({ anchors: activeCase.anchors, timeline: activeCase.timeline }, null, 2)),
            ),
          ),
        !loading &&
          !activeDoc &&
          !activePrecedent &&
          !activeCase &&
          h('div', { className: 'cr-card cr-muted' }, '在左侧选择一份规范文档、判例或案例即可查看正文与修订历史。'),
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
          { ref: modalRef, className: 'cr-modal', role: 'dialog', 'aria-modal': 'true' },
          h(
            'div',
            { className: 'cr-card-title' },
            h('span', null, promptModal.mode === 'ask' ? `对「${promptModal.targetLabel}」提问` : `修订「${promptModal.targetLabel}」`),
            h('button', { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-ghost cr-btn-icon', 'aria-label': '关闭', onClick: () => setPromptModal(null) }, h(XIcon, { size: 13 })),
          ),
          h('textarea', {
            className: 'cr-textarea cr-prompt-area',
            placeholder: `输入内容（${primaryModifierLabel()}+Enter 发送，Esc 关闭）…`,
            value: promptText,
            autoFocus: true,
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
            { className: 'cr-modal-actions' },
            h('button', { type: 'button', className: 'cr-btn', onClick: () => setPromptModal(null) }, '取消'),
            h(
              'button',
              {
                type: 'button',
                className: 'cr-btn cr-btn-primary',
                disabled: busy || !promptText.trim(),
                onClick: () => void handleSendPrompt(),
              },
              '发送到会话',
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
          { ref: modalRef, className: 'cr-modal', role: 'dialog', 'aria-modal': 'true' },
          h(
            'div',
            { className: 'cr-card-title' },
            h('span', null, '新建规范档案'),
            h('button', { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-ghost cr-btn-icon', 'aria-label': '关闭', onClick: () => setNewDocOpen(false) }, h(XIcon, { size: 13 })),
          ),
          h(
            'div',
            { className: 'cr-form-grid-2' },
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
              placeholder: '相对路径，如 specs/software-spec.md',
              value: newPath,
              onChange: (e: any) => setNewPath(e.target.value),
            }),
          ),
          h('input', {
            type: 'text',
            className: 'cr-input cr-input-full',
            placeholder: '标题（可选，留空自动提取一级标题）',
            value: newTitle,
            onChange: (e: any) => setNewTitle(e.target.value),
          }),
          h('textarea', {
            className: 'cr-textarea cr-editor-area-sm',
            value: newContent,
            onChange: (e: any) => setNewContent(e.target.value),
          }),
          h('input', {
            type: 'text',
            className: 'cr-input cr-input-full-lg',
            placeholder: '创建原因（可选）…',
            value: newRationale,
            onChange: (e: any) => setNewRationale(e.target.value),
          }),
          h(
            'label',
            { className: 'cr-checkbox-label cr-mb-lg' },
            h('input', {
              type: 'checkbox',
              checked: newProtect,
              onChange: (e: any) => setNewProtect(Boolean(e.target.checked)),
            }),
            h('span', null, '纳入项目正式规范，并在修改前需要人工审批'),
          ),
          h(
            'div',
            { className: 'cr-modal-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'cr-btn',
                disabled: busy || !newPath.trim(),
                onClick: () => void handleCreateNewDoc('apply_now'),
              },
              '直接创建',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'cr-btn cr-btn-primary',
                disabled: busy || !newPath.trim(),
                onClick: () => void handleCreateNewDoc('propose'),
              },
              '提交审阅',
            ),
          ),
        ),
      ),
  )
}
