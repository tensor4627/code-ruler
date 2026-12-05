import {
  fetchReviews,
  postReviewAction,
  postReviewAnnotate,
  resolveClientSessionCwd,
  sendPromptToSession,
  type DiffHunkDto,
  type DiffLineDto,
  type ReviewAnnotationDto,
  type ReviewFileDto,
  type ReviewsResponseDto,
  type ReviewViewDto,
} from './api.ts'
import { formatIsoShort, Fragment, h, isPrimarySubmitShortcut, primaryModifierLabel, React, type ClientContext } from './runtime.ts'

export interface ReviewViewProps {
  readonly ctx: ClientContext
  readonly sessionId?: string
  readonly openView?: (view: string, focus?: string) => void
}

function hunkKey(path: string, hunkIndex: number): string {
  return `${path}::${hunkIndex}`
}

function stateBadgeInfo(state: string): { readonly label: string; readonly cls: string } {
  switch (state) {
    case 'pending_review':
      return { label: '待审阅', cls: 'cr-badge-amber' }
    case 'draft':
      return { label: '草稿', cls: 'cr-badge' }
    case 'applied':
      return { label: '已批准并应用', cls: 'cr-badge-green' }
    case 'approved':
      return { label: '已批准', cls: 'cr-badge-green' }
    case 'returned':
      return { label: '已退回修订', cls: 'cr-badge-amber' }
    case 'rejected':
      return { label: '已拒绝', cls: 'cr-badge-red' }
    case 'apply_conflict':
    case 'baseline_changed':
      return { label: '基线冲突', cls: 'cr-badge-red' }
    default:
      return { label: state, cls: 'cr-badge' }
  }
}

function collectAllHunkKeys(review: ReviewViewDto): Set<string> {
  const keys = new Set<string>()
  for (const file of review.files) {
    const count = Math.max(1, file.hunks.length)
    for (let idx = 0; idx < count; idx += 1) {
      keys.add(hunkKey(file.path, idx))
    }
  }
  return keys
}

interface InlineDraft {
  readonly filePath: string
  readonly hunkIndex: number | null
  readonly lineSide: 'old' | 'new' | 'context' | null
  readonly lineNumber: number | null
  readonly quote: string | null
}

export function CodeRulerReviewView(props: ReviewViewProps) {
  const { ctx, sessionId, openView } = props
  const detectedCwd = resolveClientSessionCwd(ctx, sessionId)
  const [overrideProjectRoot, setOverrideProjectRoot] = React.useState<string>('')
  const [selectedProposalId, setSelectedProposalId] = React.useState<string>('')
  const [data, setData] = React.useState<ReviewsResponseDto | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [banner, setBanner] = React.useState<{
    readonly text: string
    readonly revisionPrompt?: string
  } | null>(null)

  const [selectedKeys, setSelectedKeys] = React.useState<Set<string>>(() => new Set())
  const [collapsedFiles, setCollapsedFiles] = React.useState<Set<string>>(() => new Set())
  const [draft, setDraft] = React.useState<InlineDraft | null>(null)
  const [draftComment, setDraftComment] = React.useState('')
  const [editingId, setEditingId] = React.useState<string | null>(null)
  const [editingText, setEditingText] = React.useState('')
  const [generalComment, setGeneralComment] = React.useState('')

  const activeProjectRoot = overrideProjectRoot || detectedCwd || undefined

  const loadReviews = React.useCallback(
    async (proposalId?: string) => {
      setLoading(true)
      setError(null)
      try {
        const res = await fetchReviews({
          sessionId,
          projectRoot: activeProjectRoot,
          proposalId: proposalId || undefined,
        })
        setData(res)
        if (res.activeReview) {
          setSelectedProposalId(res.activeReview.proposalId)
          setSelectedKeys(collectAllHunkKeys(res.activeReview))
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
    void loadReviews(selectedProposalId || undefined)
  }, [activeProjectRoot, sessionId])

  const activeReview = data?.activeReview ?? null
  const annotations = data?.annotations ?? []
  const isDecidable =
    activeReview?.state === 'pending_review' || activeReview?.state === 'draft'

  const allKeys = activeReview ? collectAllHunkKeys(activeReview) : new Set<string>()
  const selectedCount = [...selectedKeys].filter((k) => allKeys.has(k)).length
  const totalCount = allKeys.size
  const openAnnotationCount = annotations.filter((a) => a.status === 'open').length

  const toggleHunk = (filePath: string, hunkIndex: number) => {
    const key = hunkKey(filePath, hunkIndex)
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleFileAll = (file: ReviewFileDto, checked: boolean) => {
    const count = Math.max(1, file.hunks.length)
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      for (let i = 0; i < count; i += 1) {
        const key = hunkKey(file.path, i)
        if (checked) next.add(key)
        else next.delete(key)
      }
      return next
    })
  }

  const toggleCollapseFile = (path: string) => {
    setCollapsedFiles((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const handleSaveAnnotation = async () => {
    if (!activeReview || !draft || !draftComment.trim()) return
    setBusy(true)
    setError(null)
    try {
      await postReviewAnnotate({
        action: 'add',
        sessionId,
        projectRoot: data?.projectRoot ?? activeProjectRoot,
        proposalId: activeReview.proposalId,
        revision: activeReview.revision,
        filePath: draft.filePath,
        hunkIndex: draft.hunkIndex,
        lineSide: draft.lineSide,
        lineNumber: draft.lineNumber,
        quote: draft.quote,
        comment: draftComment.trim(),
      })
      setDraft(null)
      setDraftComment('')
      await loadReviews(activeReview.proposalId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleUpdateAnnotation = async (annotationId: string) => {
    if (!activeReview || !editingText.trim()) return
    setBusy(true)
    setError(null)
    try {
      await postReviewAnnotate({
        action: 'update',
        annotationId,
        comment: editingText.trim(),
      })
      setEditingId(null)
      setEditingText('')
      await loadReviews(activeReview.proposalId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteAnnotation = async (annotationId: string) => {
    if (!activeReview) return
    setBusy(true)
    setError(null)
    try {
      await postReviewAnnotate({ action: 'delete', annotationId })
      await loadReviews(activeReview.proposalId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleApproveAll = async () => {
    if (!activeReview) return
    setBusy(true)
    setError(null)
    setBanner(null)
    try {
      const res = await postReviewAction({
        action: 'approve_all',
        sessionId,
        projectRoot: data?.projectRoot ?? activeProjectRoot,
        proposalId: activeReview.proposalId,
        revision: activeReview.revision,
        digest: activeReview.reviewDigest,
        comment: generalComment.trim() || undefined,
      })
      setBanner({
        text: `已全部批准并应用提案 ${activeReview.proposalId}@${activeReview.revision}（写入 ${res.apply?.filesWrittenCount ?? 0} 个文件）。`,
      })
      setGeneralComment('')
      await loadReviews(activeReview.proposalId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleApproveSelected = async () => {
    if (!activeReview || selectedCount === 0) return
    setBusy(true)
    setError(null)
    setBanner(null)
    try {
      const selectedHunks: Array<{ path: string; hunkIndex: number }> = []
      for (const file of activeReview.files) {
        const count = Math.max(1, file.hunks.length)
        for (let idx = 0; idx < count; idx += 1) {
          if (selectedKeys.has(hunkKey(file.path, idx))) {
            selectedHunks.push({ path: file.path, hunkIndex: idx })
          }
        }
      }
      const res = await postReviewAction({
        action: 'approve_selected',
        sessionId,
        projectRoot: data?.projectRoot ?? activeProjectRoot,
        proposalId: activeReview.proposalId,
        revision: activeReview.revision,
        digest: activeReview.reviewDigest,
        selectedHunks,
        comment: generalComment.trim() || undefined,
      })
      setBanner({
        text:
          res.remainingHunkCount > 0
            ? `已分条批准并应用 ${res.appliedHunkCount} 条修改（审计提案 ${res.appliedProposalId}）；剩余 ${res.remainingHunkCount} 条未批准改动已重算基线生成 @v${res.review?.revision ?? ''}，可继续审阅或退回 Spec。`
            : `已全部批准并应用 ${res.appliedHunkCount} 条修改。`,
      })
      await loadReviews(activeReview.proposalId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleReturnToSpec = async (dispatchToChat: boolean) => {
    if (!activeReview) return
    setBusy(true)
    setError(null)
    setBanner(null)
    try {
      const res = await postReviewAction({
        action: 'return_to_spec',
        sessionId,
        projectRoot: data?.projectRoot ?? activeProjectRoot,
        proposalId: activeReview.proposalId,
        revision: activeReview.revision,
        digest: activeReview.reviewDigest,
        generalComment: generalComment.trim() || undefined,
      })
      let dispatched = false
      if (dispatchToChat && res.revisionPrompt) {
        dispatched = await sendPromptToSession(ctx, sessionId, res.revisionPrompt)
      }
      setGeneralComment('')
      setBanner({
        text: dispatched
          ? `已保存 ${res.annotationCount} 条批注并退回提案 ${activeReview.proposalId}，同时向当前会话发送了 Spec 修订指令。`
          : `已退回提案 ${activeReview.proposalId}（共 ${res.annotationCount} 条批注）。${dispatchToChat ? '当前会话无法自动发送消息，请复制下方修订指令粘贴到对话中：' : ''}`,
        revisionPrompt: res.revisionPrompt,
      })
      await loadReviews(activeReview.proposalId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const renderAnnotationCard = (ann: ReviewAnnotationDto) => {
    const isEditing = editingId === ann.annotationId
    const anchorLabel = [
      ann.filePath || '整份提案',
      ann.hunkIndex !== null ? `块 #${ann.hunkIndex + 1}` : null,
      ann.lineNumber !== null ? `L${ann.lineNumber}` : null,
    ]
      .filter(Boolean)
      .join(' · ')

    return h(
      'div',
      { key: ann.annotationId, className: 'cr-annotation-card' },
      h(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '4px' } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
          h('span', { className: 'cr-badge cr-badge-amber' }, `💬 ${anchorLabel}`),
          ann.status !== 'open' &&
            h('span', { className: 'cr-badge' }, ann.status === 'submitted' ? '已退回 Spec' : '已解决'),
        ),
        isDecidable &&
          !isEditing &&
          h(
            'div',
            { style: { display: 'flex', gap: '4px' } },
            h(
              'button',
              {
                type: 'button',
                className: 'cr-btn cr-btn-xs',
                disabled: busy,
                onClick: () => {
                  setEditingId(ann.annotationId)
                  setEditingText(ann.comment)
                },
              },
              '编辑',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'cr-btn cr-btn-xs cr-btn-danger',
                disabled: busy,
                onClick: () => void handleDeleteAnnotation(ann.annotationId),
              },
              '删除',
            ),
          ),
      ),
      ann.quote &&
        h(
          'div',
          {
            className: 'cr-muted',
            style: { fontFamily: 'monospace', fontSize: '11px', marginBottom: '4px', paddingLeft: '6px', borderLeft: '2px solid rgba(128,128,128,0.35)' },
          },
          ann.quote,
        ),
      isEditing
        ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
            h('textarea', {
              className: 'cr-textarea',
              value: editingText,
              onChange: (e: any) => setEditingText(e.target.value),
              onKeyDown: (e: any) => {
                if (isPrimarySubmitShortcut(e)) {
                  e.preventDefault()
                  void handleUpdateAnnotation(ann.annotationId)
                } else if (e.key === 'Escape') {
                  setEditingId(null)
                }
              },
            }),
            h(
              'div',
              { style: { display: 'flex', gap: '6px' } },
              h(
                'button',
                { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-primary', disabled: busy, onClick: () => void handleUpdateAnnotation(ann.annotationId) },
                '保存批注',
              ),
              h(
                'button',
                { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => setEditingId(null) },
                '取消',
              ),
            ),
          )
        : h('div', { style: { whiteSpace: 'pre-wrap' } }, ann.comment),
    )
  }

  const renderInlineComposer = (filePath: string, hunkIndex: number | null) => {
    if (!draft || draft.filePath !== filePath || draft.hunkIndex !== hunkIndex) return null
    const targetDesc = draft.lineNumber
      ? `${filePath || '整份提案'} · 第 ${draft.lineNumber} 行`
      : hunkIndex !== null
        ? `${filePath} · 修订块 #${hunkIndex + 1}`
        : filePath || '整份提案'
    return h(
      'div',
      { className: 'cr-annotation-card', style: { background: 'rgba(37,99,235,0.06)', borderLeftColor: '#2563eb' } },
      h('div', { style: { fontWeight: 600, fontSize: '12px', marginBottom: '4px' } }, `新增修订批注：${targetDesc}`),
      draft.quote &&
        h('div', { className: 'cr-muted', style: { fontFamily: 'monospace', fontSize: '11px', marginBottom: '6px' } }, `引用：${draft.quote}`),
      h('textarea', {
        className: 'cr-textarea',
        placeholder: `写下要求 Spec 调整的具体说明（${primaryModifierLabel()}+Enter 提交，Esc 取消）...`,
        value: draftComment,
        onChange: (e: any) => setDraftComment(e.target.value),
        onKeyDown: (e: any) => {
          if (isPrimarySubmitShortcut(e)) {
            e.preventDefault()
            void handleSaveAnnotation()
          } else if (e.key === 'Escape') {
            setDraft(null)
            setDraftComment('')
          }
        },
      }),
      h(
        'div',
        { style: { display: 'flex', gap: '6px', marginTop: '6px' } },
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn cr-btn-xs cr-btn-primary',
            disabled: busy || !draftComment.trim(),
            onClick: () => void handleSaveAnnotation(),
          },
          '保存批注',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn cr-btn-xs',
            onClick: () => {
              setDraft(null)
              setDraftComment('')
            },
          },
          '取消',
        ),
      ),
    )
  }

  const renderDiffLines = (file: ReviewFileDto, hunk: DiffHunkDto, hunkIdx: number) => {
    return h(
      'table',
      { className: 'cr-diff-table' },
      h(
        'tbody',
        null,
        hunk.lines.map((line: DiffLineDto, lineIdx: number) => {
          const rowCls =
            line.kind === 'add'
              ? 'cr-diff-row cr-diff-add'
              : line.kind === 'del'
                ? 'cr-diff-row cr-diff-del'
                : 'cr-diff-row'
          const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '
          const side: 'old' | 'new' | 'context' =
            line.kind === 'del' ? 'old' : line.kind === 'add' ? 'new' : 'context'
          const lineNum = line.newLine ?? line.oldLine

          return h(
            'tr',
            { key: lineIdx, className: rowCls },
            h('td', { className: 'cr-diff-ln' }, line.oldLine !== null ? String(line.oldLine) : ''),
            h('td', { className: 'cr-diff-ln' }, line.newLine !== null ? String(line.newLine) : ''),
            h('td', { className: 'cr-diff-sign' }, sign),
            h(
              'td',
              { className: 'cr-diff-code' },
              h(
                'div',
                { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' } },
                h('span', { style: { flex: 1 } }, line.content || ' '),
                isDecidable &&
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'cr-btn cr-btn-xs cr-diff-annotate-btn',
                      title: '在此行添加 Word 审阅批注',
                      onClick: () => {
                        setDraft({
                          filePath: file.path,
                          hunkIndex: hunkIdx,
                          lineSide: side,
                          lineNumber: lineNum,
                          quote: line.content,
                        })
                        setDraftComment('')
                      },
                    },
                    '+ 批注',
                  ),
              ),
            ),
          )
        }),
      ),
    )
  }

  const topAnnotations = annotations.filter((a) => !a.filePath || a.hunkIndex === null)

  return h(
    'div',
    { className: 'cr-review-shell' },
    h(
      'div',
      { className: 'cr-view-topbar' },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
        h('strong', null, 'Word 修订模式 · Spec 提案审阅'),
        data?.projectRoot && h('span', { className: 'cr-badge cr-path-badge', title: data.projectRoot }, data.projectRoot),
        data &&
          data.knownProjects.length > 0 &&
          h(
            'select',
            {
              className: 'cr-select',
              value: overrideProjectRoot || data.projectRoot || '',
              onChange: (e: any) => {
                setSelectedProposalId('')
                setOverrideProjectRoot(e.target.value)
              },
            },
            !data.projectRoot && h('option', { value: '' }, '选择绑定工作区...'),
            data.knownProjects.map((p) =>
              h('option', { key: p.projectId, value: p.projectRoot }, `${p.projectName} (${p.proposalCount} 提案)`),
            ),
          ),
      ),
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
        openView &&
          h(
            'button',
            {
              type: 'button',
              className: 'cr-btn cr-btn-xs',
              onClick: () => openView('code-ruler-archives', ''),
            },
            '前往「档案」',
          ),
        h(
          'button',
          {
            type: 'button',
            className: 'cr-btn cr-btn-xs',
            disabled: loading || busy,
            onClick: () => void loadReviews(activeReview?.proposalId),
          },
          loading ? '加载中...' : '刷新提案',
        ),
      ),
    ),
    error &&
      h('div', { style: { padding: '8px 16px', background: 'rgba(220,38,38,0.1)', color: '#dc2626', fontSize: '12px' } }, error),
    banner &&
      h(
        'div',
        { style: { padding: '8px 16px', background: 'rgba(22,163,74,0.1)', borderBottom: '1px solid rgba(22,163,74,0.25)', fontSize: '12px' } },
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('span', null, banner.text),
          h(
            'div',
            { style: { display: 'flex', gap: '6px' } },
            openView &&
              banner.revisionPrompt &&
              h(
                'button',
                { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-primary', onClick: () => openView('chat', '') },
                '切回「对话」查看进度',
              ),
            h(
              'button',
              { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => setBanner(null) },
              '关闭提示',
            ),
          ),
        ),
        banner.revisionPrompt &&
          h(
            'pre',
            { style: { margin: '6px 0 0', padding: '8px', background: 'rgba(0,0,0,0.06)', borderRadius: '6px', whiteSpace: 'pre-wrap', fontSize: '11px' } },
            banner.revisionPrompt,
          ),
      ),
    h(
      'div',
      { className: 'cr-split' },
      // Left Proposal Rail
      h(
        'div',
        { className: 'cr-left-rail' },
        h('div', { className: 'cr-muted', style: { padding: '2px 4px 6px', fontWeight: 600 } }, `工作区提案 (${data?.proposals.length ?? 0})`),
        (!data || data.proposals.length === 0) &&
          h('div', { className: 'cr-muted', style: { padding: '12px 6px' } }, '当前工作区暂无 Spec 提案。由 Spec 角色调用 sdd_propose 后，修改会出现在这里供分条审批。'),
        data?.proposals.map((p) => {
          const b = stateBadgeInfo(p.state)
          const active = activeReview?.proposalId === p.proposalId
          return h(
            'button',
            {
              key: p.proposalId,
              type: 'button',
              className: `cr-rail-item${active ? ' is-active' : ''}`,
              onClick: () => {
                setSelectedProposalId(p.proposalId)
                void loadReviews(p.proposalId)
              },
            },
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
              h('strong', { style: { fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, p.title),
              h('span', { className: `cr-badge ${b.cls}` }, b.label),
            ),
            h(
              'div',
              { className: 'cr-muted', style: { fontSize: '11px' } },
              `${p.proposalId}@v${p.currentRevision} · ${p.shortCode}`,
            ),
            h(
              'div',
              { className: 'cr-muted', style: { fontSize: '11px' } },
              `${p.fileCount} 文件 · ${p.hunkCount} 修订块${p.openAnnotationCount > 0 ? ` · ${p.openAnnotationCount} 批注` : ''}`,
            ),
          )
        }),
      ),
      // Right Word Track-Changes Detail Pane
      h(
        'div',
        { className: 'cr-main-pane' },
        !activeReview
          ? h(
              'div',
              { className: 'cr-card cr-muted' },
              '请在左侧选择一条 Spec 提案；若尚未创建提案，可让主代理派发 Spec 起草规范变更，或在「档案」中在线编辑并提交审阅。',
            )
          : h(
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
                    h('span', null, activeReview.title),
                    h('span', { className: `cr-badge ${stateBadgeInfo(activeReview.state).cls}` }, stateBadgeInfo(activeReview.state).label),
                    h('span', { className: 'cr-badge' }, `${activeReview.proposalId}@v${activeReview.revision} · #${activeReview.shortCode}`),
                  ),
                  isDecidable &&
                    h(
                      'div',
                      { style: { display: 'flex', gap: '6px' } },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'cr-btn cr-btn-xs',
                          onClick: () => setSelectedKeys(collectAllHunkKeys(activeReview)),
                        },
                        '全选所有修改',
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'cr-btn cr-btn-xs',
                          onClick: () => setSelectedKeys(new Set()),
                        },
                        '全部暂不选',
                      ),
                    ),
                ),
                h('div', { style: { marginBottom: '6px' } }, activeReview.rationale),
                h(
                  'div',
                  { className: 'cr-muted', style: { fontSize: '11px' } },
                  `依据证据：${activeReview.evidenceVersion} · 更新时间：${formatIsoShort(activeReview.updatedAt)} · 摘要：${activeReview.reviewDigest.slice(0, 16)}…`,
                ),
                activeReview.decision &&
                  h(
                    'div',
                    { style: { marginTop: '8px', padding: '8px', borderRadius: '8px', background: 'var(--dsw-alias-bg-layer2, rgba(128,128,128,0.08))', fontSize: '12px' } },
                    h('strong', null, `决策记录：${activeReview.decision.decision} · ${formatIsoShort(activeReview.decision.decidedAt)}`),
                    activeReview.applyOperation &&
                      h('span', { className: 'cr-badge cr-badge-green', style: { marginLeft: '8px' } }, `应用状态: ${activeReview.applyOperation.status}`),
                  ),
                topAnnotations.length > 0 &&
                  h('div', { className: 'cr-annotation-list', style: { marginTop: '10px', borderRadius: '8px' } }, topAnnotations.map(renderAnnotationCard)),
              ),
              activeReview.files.map((file) => {
                const count = Math.max(1, file.hunks.length)
                let fileSelected = 0
                for (let idx = 0; idx < count; idx += 1) {
                  if (selectedKeys.has(hunkKey(file.path, idx))) fileSelected += 1
                }
                const isCollapsed = collapsedFiles.has(file.path)
                const opBadge =
                  file.op === 'add'
                    ? 'cr-badge-green'
                    : file.op === 'delete'
                      ? 'cr-badge-red'
                      : 'cr-badge-blue'

                return h(
                  'div',
                  { key: file.path, className: 'cr-file-card' },
                  h(
                    'div',
                    { className: 'cr-file-hdr' },
                    h(
                      'div',
                      { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                      isDecidable &&
                        h('input', {
                          type: 'checkbox',
                          checked: fileSelected === count,
                          onChange: (e: any) => toggleFileAll(file, Boolean(e.target.checked)),
                        }),
                      h('span', { className: `cr-badge ${opBadge}` }, file.op.toUpperCase()),
                      h('strong', null, file.path),
                      h('span', { className: 'cr-muted' }, `(${fileSelected}/${count} 块已选)`),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'cr-btn cr-btn-xs',
                        onClick: () => toggleCollapseFile(file.path),
                      },
                      isCollapsed ? '展开' : '折叠',
                    ),
                  ),
                  !isCollapsed &&
                    (file.hunks.length === 0
                      ? h(
                          'div',
                          { className: 'cr-hunk-box' },
                          h(
                            'div',
                            { className: 'cr-hunk-bar' },
                            h('span', null, file.op === 'add' ? '新增空文件 / 全文件新增' : '删除文件'),
                            isDecidable &&
                              h(
                                'div',
                                { style: { display: 'flex', gap: '6px' } },
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: `cr-btn cr-btn-xs${selectedKeys.has(hunkKey(file.path, 0)) ? ' cr-btn-green' : ''}`,
                                    onClick: () => toggleHunk(file.path, 0),
                                  },
                                  selectedKeys.has(hunkKey(file.path, 0)) ? '✓ 接受此变更' : '✗ 暂不接受',
                                ),
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: 'cr-btn cr-btn-xs',
                                    onClick: () => {
                                      setDraft({ filePath: file.path, hunkIndex: 0, lineSide: null, lineNumber: null, quote: null })
                                      setDraftComment('')
                                    },
                                  },
                                  '💬 批注',
                                ),
                              ),
                          ),
                          renderInlineComposer(file.path, 0),
                          annotations.some((a) => a.filePath === file.path && a.hunkIndex === 0) &&
                            h(
                              'div',
                              { className: 'cr-annotation-list' },
                              annotations
                                .filter((a) => a.filePath === file.path && a.hunkIndex === 0)
                                .map(renderAnnotationCard),
                            ),
                        )
                      : file.hunks.map((hunk, hunkIdx) => {
                          const key = hunkKey(file.path, hunkIdx)
                          const isSel = selectedKeys.has(key)
                          const hunkAnnotations = annotations.filter(
                            (a) => a.filePath === file.path && a.hunkIndex === hunkIdx,
                          )

                          return h(
                            'div',
                            {
                              key: hunkIdx,
                              className: `cr-hunk-box${isDecidable && !isSel ? ' is-unselected' : ''}`,
                            },
                            h(
                              'div',
                              { className: 'cr-hunk-bar' },
                              h(
                                'span',
                                null,
                                `修订块 #${hunkIdx + 1} · @@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`,
                              ),
                              isDecidable &&
                                h(
                                  'div',
                                  { style: { display: 'flex', gap: '6px' } },
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: `cr-btn cr-btn-xs${isSel ? ' cr-btn-green' : ''}`,
                                      onClick: () => toggleHunk(file.path, hunkIdx),
                                    },
                                    isSel ? '✓ 接受此条' : '✗ 暂不接受',
                                  ),
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'cr-btn cr-btn-xs',
                                      onClick: () => {
                                        setDraft({
                                          filePath: file.path,
                                          hunkIndex: hunkIdx,
                                          lineSide: null,
                                          lineNumber: null,
                                          quote: null,
                                        })
                                        setDraftComment('')
                                      },
                                    },
                                    '💬 批注此段',
                                  ),
                                ),
                            ),
                            renderDiffLines(file, hunk, hunkIdx),
                            renderInlineComposer(file.path, hunkIdx),
                            hunkAnnotations.length > 0 &&
                              h('div', { className: 'cr-annotation-list' }, hunkAnnotations.map(renderAnnotationCard)),
                          )
                        })),
                )
              }),
            ),
      ),
    ),
    isDecidable &&
      activeReview &&
      h(
        'div',
        { className: 'cr-sticky-actionbar' },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 260px' } },
          h(
            'div',
            { style: { fontSize: '12px', fontWeight: 600 } },
            `已选接受 ${selectedCount} / ${totalCount} 条修改 · 待发送 ${openAnnotationCount} 条批注`,
          ),
          h('input', {
            type: 'text',
            className: 'cr-input',
            placeholder: '补充总体审阅说明或退回修改要求（可选）...',
            value: generalComment,
            onChange: (e: any) => setGeneralComment(e.target.value),
          }),
        ),
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } },
          h(
            'button',
            {
              type: 'button',
              className: 'cr-btn cr-btn-green',
              disabled: busy,
              onClick: () => void handleApproveAll(),
            },
            `全部批准并应用 (${totalCount})`,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'cr-btn cr-btn-primary',
              disabled: busy || selectedCount === 0,
              onClick: () => void handleApproveSelected(),
            },
            `分条批准已选 (${selectedCount})`,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'cr-btn cr-btn-amber',
              disabled: busy || (openAnnotationCount === 0 && !generalComment.trim()),
              onClick: () => void handleReturnToSpec(true),
            },
            '退回并要求 Spec 重新修改',
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'cr-btn',
              disabled: busy || (openAnnotationCount === 0 && !generalComment.trim()),
              onClick: () => void handleReturnToSpec(false),
            },
            '仅记录退回',
          ),
        ),
      ),
  )
}
