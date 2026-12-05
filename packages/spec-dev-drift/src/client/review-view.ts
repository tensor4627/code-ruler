import {
  fetchReviews,
  postReviewAction,
  resolveClientSessionCwd,
  type DiffHunkDto,
  type DiffLineDto,
  type ReviewAnnotationDto,
  type ReviewFileDto,
  type ReviewReplacementDto,
  type ReviewsResponseDto,
  type ReviewViewDto,
} from './api.ts'
import { isMarkdownReviewPath, MarkdownRevisionPreview } from './markdown-revision-preview.ts'
import { useReviewAnnotations } from './review-annotations.ts'
import { ReviewDiscussionDrawer } from './review-question-pane.ts'
import { createReviewTextIndex, renderReviewSourceText, type ReviewTextMark } from './review-text-anchors.ts'
import { useReviewReplacementMotion } from './review-replacement-motion.ts'
import { formatIsoShort, Fragment, h, React, type ClientContext } from './runtime.ts'

export interface ReviewViewProps {
  readonly ctx: ClientContext
  readonly sessionId?: string
  readonly bindingSessionId?: string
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

const DIFF_LAYOUT_OPTIONS = [
  { value: 'unified', label: '统一' },
  { value: 'split', label: '对照' },
] as const
const MARKDOWN_VIEW_OPTIONS = [
  { value: 'source', label: '源码' },
  { value: 'rendered', label: '渲染' },
] as const
type ReviewOption<T> = { readonly value: T; readonly label: string }

function renderReviewModeSwitch<T extends string>(
  label: string,
  options: readonly [ReviewOption<T>, ReviewOption<T>],
  value: T,
  select: (next: T) => void,
) {
  return h(
    'div',
    {
      className: `cr-tabs cr-review-mode-switch${value === options[1].value ? ' is-second' : ''}`,
      role: 'group',
      'aria-label': label,
    },
    options.map((option) => h(
      'button',
      {
        key: option.value,
        type: 'button',
        className: `cr-tab${option.value === value ? ' is-active' : ''}`,
        'aria-pressed': option.value === value,
        onClick: () => select(option.value),
      },
      option.label,
    )),
  )
}

interface SplitDiffRow {
  readonly before?: DiffLineDto
  readonly after?: DiffLineDto
}

function alignSplitDiffLines(lines: readonly DiffLineDto[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  const deleted: DiffLineDto[] = []
  const added: DiffLineDto[] = []

  const appendChanges = () => {
    // Match changes in order within each contiguous block. Context anchors the next block.
    for (let index = 0; index < Math.max(deleted.length, added.length); index += 1) {
      rows.push({ before: deleted[index], after: added[index] })
    }
    deleted.length = 0
    added.length = 0
  }

  for (const line of lines) {
    switch (line.kind) {
      case 'del':
        deleted.push(line)
        break
      case 'add':
        added.push(line)
        break
      case 'context':
        appendChanges()
        rows.push({ before: line, after: line })
        break
    }
  }
  appendChanges()
  return rows
}

export function CodeRulerReviewView(props: ReviewViewProps) {
  const { ctx, sessionId } = props
  const projectSessionId = sessionId ?? props.bindingSessionId
  const activeProjectRoot = resolveClientSessionCwd(ctx, projectSessionId)
  const [data, setData] = React.useState<ReviewsResponseDto | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [banner, setBanner] = React.useState<string | null>(null)
  const [selectedKeys, setSelectedKeys] = React.useState<Set<string>>(() => new Set())
  const [proposalRailExpanded, setProposalRailExpanded] = React.useState(false)
  const [collapsedFiles, setCollapsedFiles] = React.useState<Set<string>>(() => new Set())
  const [splitDiffFiles, setSplitDiffFiles] = React.useState<Set<string>>(() => new Set())
  const [renderedMarkdownFiles, setRenderedMarkdownFiles] = React.useState<Set<string>>(() => new Set())
  const [replacement, setReplacement] = React.useState<ReviewReplacementDto | null>(null)
  const currentReview = React.useRef<ReviewViewDto | null>(null)
  const contentRoot = React.useRef<HTMLElement | null>(null)
  const captureReplacementMotion = useReviewReplacementMotion(contentRoot, replacement)
  const requestGeneration = React.useRef(0)
  const selectedReviewDigest = React.useRef<string | undefined>(undefined)

  const applyReviewData = React.useCallback((response: ReviewsResponseDto) => {
    const review = response.activeReview
    const previous = currentReview.current
    if (review?.reviewDigest !== selectedReviewDigest.current) {
      selectedReviewDigest.current = review?.reviewDigest
      const edit = response.lastAnnotationEdit
      if (review && edit && previous?.proposalId === review.proposalId && previous.revision === edit.previousRevision) {
        captureReplacementMotion(edit)
        setReplacement(edit)
        const keys = collectAllHunkKeys(review)
        setSelectedKeys((selected) => new Set([...selected].filter((key) => keys.has(key))))
      } else {
        setReplacement(null)
        setSelectedKeys(review ? collectAllHunkKeys(review) : new Set())
      }
    }
    currentReview.current = review
    setData(response)
  }, [captureReplacementMotion])

  const loadReviews = React.useCallback(
    async (proposalId?: string, signal?: AbortSignal) => {
      const generation = ++requestGeneration.current
      setLoading(true)
      setError(null)
      try {
        const res = await fetchReviews({
          sessionId: projectSessionId,
          projectRoot: activeProjectRoot,
          proposalId: proposalId || undefined,
          signal,
        })
        if (generation === requestGeneration.current && !signal?.aborted && !('unchanged' in res)) {
          applyReviewData(res)
        }
      } catch (err) {
        if (generation === requestGeneration.current && !signal?.aborted) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (generation === requestGeneration.current && !signal?.aborted) setLoading(false)
      }
    },
    [projectSessionId, activeProjectRoot, applyReviewData],
  )

  React.useEffect(() => {
    const abort = new AbortController()
    void loadReviews(undefined, abort.signal)
    return () => abort.abort()
  }, [loadReviews])

  const activeReview = data?.activeReview ?? null
  const activeProposalId = activeReview?.proposalId
  const changeToken = data?.changeToken
  const processing = data?.annotations.some(({ status }) => status === 'processing' || status === 'queued')

  React.useEffect(() => {
    if (!projectSessionId || !changeToken || loading || busy) return
    const abort = new AbortController()
    let inFlight = false
    const refresh = async () => {
      if (inFlight || document.visibilityState === 'hidden') return
      const generation = requestGeneration.current
      inFlight = true
      try {
        const res = await fetchReviews({
          sessionId: projectSessionId,
          projectRoot: activeProjectRoot,
          proposalId: activeProposalId,
          since: changeToken,
          signal: abort.signal,
        })
        if (!abort.signal.aborted && generation === requestGeneration.current && !('unchanged' in res)) {
          applyReviewData(res)
        }
      } catch {
        // Keep the loaded review available and retry on the next interval.
      } finally {
        inFlight = false
      }
    }
    const timer = window.setInterval(() => void refresh(), processing ? 450 : 2000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      abort.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [projectSessionId, activeProjectRoot, activeProposalId, changeToken, loading, busy, applyReviewData, processing])

  const proposals = data?.proposals ?? []
  const isDecidable = activeReview?.state === 'pending_review' || activeReview?.state === 'draft'
  const updateAnnotation = React.useCallback((annotation: ReviewAnnotationDto) => {
    setData((previous) => {
      if (!previous || previous.activeReview?.proposalId !== annotation.proposalId) return previous
      const exists = previous.annotations.some((item) => item.annotationId === annotation.annotationId)
      return { ...previous, annotations: exists
        ? previous.annotations.map((item) => item.annotationId === annotation.annotationId ? annotation : item)
        : [...previous.annotations, annotation] }
    })
  }, [])
  const removeAnnotation = React.useCallback((id: string) => {
    setData((previous) => previous && ({ ...previous, annotations: previous.annotations.filter((item) => item.annotationId !== id) }))
  }, [])
  const reportAnnotationError = React.useCallback((error: unknown) => {
    setError(error instanceof Error ? error.message : String(error))
  }, [])
  const inline = useReviewAnnotations({
    review: activeReview,
    annotations: data?.annotations ?? [],
    sessionId: projectSessionId,
    projectRoot: data?.projectRoot ?? activeProjectRoot,
    onChange: updateAnnotation,
    onRemove: removeAnnotation,
    onError: reportAnnotationError,
    enabled: isDecidable && !busy,
  })
  const marks: ReviewTextMark[] = inline.entries.flatMap((item) => (
    !item.unmatched && item.lineNumber !== null && (item.lineSide === 'old' || item.lineSide === 'new') &&
      item.startOffset != null && item.endOffset != null
      ? [{
          annotationId: item.annotationId,
          number: item.number,
          colorIndex: item.colorIndex,
          processing: item.status === 'processing',
          discussion: item.kind === 'question',
          filePath: item.filePath,
          hunkIndex: item.hunkIndex,
          lineSide: item.lineSide,
          lineNumber: item.lineNumber,
          endLineNumber: item.endLineNumber ?? item.lineNumber,
          startOffset: item.startOffset,
          endOffset: item.endOffset,
          quote: item.quote ?? '',
        }]
      : []
  ))
  const legacyAnnotations = inline.entries.filter((item) => item.startOffset == null || item.unmatched || item.error)
  const allKeys = activeReview ? collectAllHunkKeys(activeReview) : new Set<string>()
  const selectedCount = [...selectedKeys].filter((key) => allKeys.has(key)).length
  const totalCount = allKeys.size

  const renderLegacyAnnotations = (filePath: string) => {
    const entries = legacyAnnotations.filter((item) => item.filePath === filePath)
    return entries.length > 0 && h('div', { className: 'cr-review-legacy-notes' }, entries.map((item) => h(
      'button',
      {
        key: item.annotationId,
        type: 'button',
        className: 'cr-btn cr-btn-xs',
        'data-cr-annotation-id': item.annotationId,
        onClick: (event: { currentTarget: HTMLElement }) => inline.openNote(item.annotationId, event.currentTarget.getBoundingClientRect()),
      },
      item.unmatched ? `#${item.number} · 找不到原选区` : `#${item.number} ${item.comment.slice(0, 48)}`,
    )))
  }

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
    inline.clearSelection()
    setCollapsedFiles((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const setMarkdownRendered = (path: string, rendered: boolean) => {
    inline.clearSelection()
    setRenderedMarkdownFiles((prev) => {
      const next = new Set(prev)
      if (rendered) next.add(path)
      else next.delete(path)
      return next
    })
  }

  const handleApproveAll = async () => {
    if (!activeReview) return
    setBusy(true)
    setError(null)
    setBanner(null)
    try {
      const res = await postReviewAction({
        action: 'approve_all',
        sessionId: projectSessionId,
        projectRoot: data?.projectRoot ?? activeProjectRoot,
        proposalId: activeReview.proposalId,
        revision: activeReview.revision,
        digest: activeReview.reviewDigest,
      })
      setBanner(`已全部批准并应用提案 ${activeReview.proposalId}@${activeReview.revision}（写入 ${res.apply?.filesWrittenCount ?? 0} 个文件）。`)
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
        sessionId: projectSessionId,
        projectRoot: data?.projectRoot ?? activeProjectRoot,
        proposalId: activeReview.proposalId,
        revision: activeReview.revision,
        digest: activeReview.reviewDigest,
        selectedHunks,
      })
      setBanner(res.remainingHunkCount > 0
            ? `已分条批准并应用 ${res.appliedHunkCount} 条修改（审计提案 ${res.appliedProposalId}）；剩余 ${res.remainingHunkCount} 条未批准改动已重算基线生成 @v${res.review?.revision ?? ''}，可继续审阅或退回 Spec。`
            : `已全部批准并应用 ${res.appliedHunkCount} 条修改。`)
      await loadReviews(activeReview.proposalId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleReturnToSpec = async () => {
    if (!activeReview) return
    setBusy(true)
    setError(null)
    setBanner(null)
    try {
      await postReviewAction({
        action: 'return_to_spec',
        sessionId: projectSessionId,
        projectRoot: data?.projectRoot ?? activeProjectRoot,
        proposalId: activeReview.proposalId,
        revision: activeReview.revision,
        digest: activeReview.reviewDigest,
        feedbackInConversation: true,
      })
      setBanner(`已记录退回提案 ${activeReview.proposalId}。`)
      await loadReviews(activeReview.proposalId)
    } catch (error) {
      reportAnnotationError(error)
    } finally {
      setBusy(false)
    }
  }

  const renderDiffLineBody = (file: ReviewFileDto, line: DiffLineDto, side: 'old' | 'new', includeAlternate = false) => {
    const lineNumber = side === 'old' ? line.oldLine : line.newLine
    const alternate = includeAlternate && side === 'new' && line.oldLine !== null ? createReviewTextIndex(file, 'old') : undefined
    return h('div', { className: 'cr-diff-line-body' },
      lineNumber !== null && renderReviewSourceText(createReviewTextIndex(file, side), lineNumber, line.content, marks, alternate, line.oldLine ?? undefined),
    )
  }

  const renderUnifiedDiffLines = (file: ReviewFileDto, hunk: DiffHunkDto) => {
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
          const side = line.kind === 'del' ? 'old' : 'new'

          return h(
            'tr',
            { key: lineIdx, className: rowCls },
            h('td', { className: 'cr-diff-ln' }, line.oldLine !== null ? String(line.oldLine) : ''),
            h('td', { className: 'cr-diff-ln' }, line.newLine !== null ? String(line.newLine) : ''),
            h('td', { className: 'cr-diff-sign' }, sign),
            h('td', { className: 'cr-diff-code' }, renderDiffLineBody(file, line, side, line.kind === 'context')),
          )
        }),
      ),
    )
  }

  const renderSplitDiffLines = (file: ReviewFileDto, hunk: DiffHunkDto, hunkIdx: number) => {
    const renderSide = (line: DiffLineDto | undefined, side: 'old' | 'new') => {
      if (!line) return h('td', { className: 'cr-diff-comparison-cell is-empty' })

      const lineNumber = side === 'old' ? line.oldLine : line.newLine
      const changeClass = line.kind === 'context' ? '' : ` cr-diff-${line.kind}`
      return h(
        'td',
        { className: `cr-diff-comparison-cell${changeClass}` },
        h(
          'div',
          { className: 'cr-diff-comparison-line' },
          h('span', { className: 'cr-diff-comparison-number' }, lineNumber),
          h('span', { className: 'cr-diff-comparison-sign', 'aria-hidden': true }, line.kind === 'context' ? '' : side === 'old' ? '-' : '+'),
          h('div', { className: 'cr-diff-code' }, renderDiffLineBody(file, line, side)),
        ),
      )
    }

    return h(
      'div',
      { className: 'cr-diff-comparison', role: 'region', tabIndex: 0, 'aria-label': `修订块 #${hunkIdx + 1} 左右对照` },
      h(
        'table',
        { className: 'cr-diff-table cr-diff-table-split' },
        h(
          'thead',
          null,
          h('tr', null, h('th', { scope: 'col' }, '原文'), h('th', { scope: 'col' }, '修改稿')),
        ),
        h(
          'tbody',
          null,
          alignSplitDiffLines(hunk.lines).map(({ before, after }, index) =>
            h('tr', { key: index }, renderSide(before, 'old'), renderSide(after, 'new')),
          ),
        ),
      ),
    )
  }

  return h(
    'div',
    { className: 'cr-review-shell' },
    error && h('div', { className: 'cr-review-notice is-error', role: 'alert' },
      h('span', null, error),
      h('button', { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => setError(null) }, '关闭'),
    ),
    banner && h('div', { className: 'cr-review-notice', role: 'status' },
      h('span', null, banner),
      h('button', { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => setBanner(null) }, '关闭'),
    ),
    isDecidable &&
      h(
        'div',
        { className: 'cr-review-actionbar' },
        h(
          'span',
          { className: 'cr-review-action-summary', role: 'status' },
          `已选接受 ${selectedCount} / ${totalCount} 条修改 · 待发送 ${inline.readyCount} 条批注`,
        ),
        h(
          'div',
          { className: 'cr-review-action-buttons', role: 'group', 'aria-label': '提案审阅操作' },
          h(
            'button',
            {
              type: 'button',
              className: 'cr-btn cr-btn-xs cr-btn-green',
              disabled: busy || inline.processingCount > 0 || inline.dispatching,
              onClick: () => void handleApproveAll(),
            },
            `全部批准并应用 (${totalCount})`,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'cr-btn cr-btn-xs cr-btn-primary',
              disabled: busy || inline.processingCount > 0 || inline.dispatching || selectedCount === 0,
              onClick: () => void handleApproveSelected(),
            },
            `分条批准已选 (${selectedCount})`,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'cr-btn cr-btn-xs cr-btn-amber',
              disabled: busy || inline.processingCount > 0 || inline.dispatching || inline.readyCount === 0,
              onClick: () => void inline.process(),
            },
            inline.processingCount ? `正在处理批注 (${inline.processingCount})` : '处理所有批注',
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'cr-btn cr-btn-xs',
              disabled: busy || inline.processingCount > 0 || inline.dispatching,
              onClick: () => void handleReturnToSpec(),
            },
            '仅记录退回',
          ),
        ),
      ),
    h(
      'div',
      { className: 'cr-split cr-review-split' },
      h(
        'aside',
        { className: 'cr-proposal-rail', 'aria-label': '工作区提案' },
        h(
          'div',
          {
            className: `cr-proposal-rail-panel${proposalRailExpanded && proposals.length ? ' is-expanded' : ''}`,
            onPointerEnter: (event: PointerEvent) => {
              if (event.pointerType === 'mouse') setProposalRailExpanded(true)
            },
            onPointerLeave: (event: PointerEvent) => {
              if (event.pointerType === 'mouse') setProposalRailExpanded(false)
            },
            onFocus: (event: { target: HTMLElement }) => {
              if (event.target.matches(':focus-visible')) setProposalRailExpanded(true)
            },
            onBlur: (event: { currentTarget: HTMLElement; relatedTarget: Node | null }) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setProposalRailExpanded(false)
            },
            onKeyDown: (event: KeyboardEvent) => {
              if (event.key === 'Escape') setProposalRailExpanded(false)
            },
          },
          proposals.length > 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'cr-proposal-rail-toggle',
                  'aria-expanded': proposalRailExpanded,
                  onClick: () => setProposalRailExpanded((expanded) => !expanded),
                },
                h('span', null, `提案 (${proposals.length})`),
                h('span', { 'aria-hidden': true }, proposalRailExpanded ? '‹' : '›'),
              )
            : h('div', { className: 'cr-proposal-rail-empty cr-muted' }, loading ? '加载提案…' : '暂无提案'),
          h(
            'div',
            { className: 'cr-proposal-rail-list' },
            proposals.map((proposal) => {
              const badge = stateBadgeInfo(proposal.state)
              const active = activeReview?.proposalId === proposal.proposalId
              const annotationCount = proposal.openAnnotationCount
              return h(
                'button',
                {
                  key: proposal.proposalId,
                  type: 'button',
                  className: `cr-rail-item${active ? ' is-active' : ''}`,
                  'aria-current': active ? 'true' : undefined,
                  onClick: () => {
                    inline.clearSelection()
                    void loadReviews(proposal.proposalId)
                  },
                },
                h(
                  'span',
                  { className: 'cr-proposal-rail-heading' },
                  h('strong', { className: 'cr-proposal-rail-title cr-proposal-rail-title-compact' }, proposal.title),
                  h('strong', { className: 'cr-proposal-rail-title cr-proposal-rail-title-expanded', 'aria-hidden': true }, proposal.title),
                ),
                h(
                  'span',
                  { className: 'cr-proposal-rail-summary' },
                  h('span', { className: `cr-badge ${badge.cls}` }, badge.label),
                  h('span', { className: 'cr-muted' }, `v${proposal.currentRevision}`),
                ),
                h(
                  'span',
                  { className: 'cr-proposal-rail-details cr-muted', 'aria-hidden': !proposalRailExpanded },
                  h(
                    'span',
                    { className: 'cr-proposal-rail-details-content' },
                    h('span', null, `${proposal.proposalId} · #${proposal.shortCode}`),
                    h('span', null, `${proposal.fileCount} 文件 · ${proposal.hunkCount} 修订块${annotationCount > 0 ? ` · ${annotationCount} 批注` : ''}`),
                  ),
                ),
              )
            }),
          ),
        ),
      ),
      // Right Word Track-Changes Detail Pane
      h(
        'div',
        {
          className: 'cr-main-pane cr-review-document',
          ref: (element: HTMLElement | null) => {
            contentRoot.current = element
            inline.root.current = element
          },
          onPointerUp: inline.select,
          onKeyUp: (event: KeyboardEvent) => { if (event.shiftKey) inline.select() },
          onClick: inline.onMarkClick,
        },
        !activeReview
          ? h(
              'div',
              { className: 'cr-card cr-muted' },
              loading
                ? '正在读取项目提案…'
                : data?.projectRoot ? 'Spec 提交提案后将在这里显示。' : '从项目会话打开审阅，即可查看该项目的提案。',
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
                renderLegacyAnnotations(''),
              ),
              activeReview.files.map((file) => {
                const count = Math.max(1, file.hunks.length)
                let fileSelected = 0
                for (let idx = 0; idx < count; idx += 1) {
                  if (selectedKeys.has(hunkKey(file.path, idx))) fileSelected += 1
                }
                const isCollapsed = collapsedFiles.has(file.path)
                const isMarkdown = isMarkdownReviewPath(file.path)
                const isRendered = isMarkdown && renderedMarkdownFiles.has(file.path)
                const diffLayout = splitDiffFiles.has(file.path) ? 'split' : 'unified'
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
                      { className: 'cr-review-file-info' },
                      isDecidable &&
                        h('input', {
                          type: 'checkbox',
                          checked: fileSelected === count,
                          onChange: (e: any) => toggleFileAll(file, Boolean(e.target.checked)),
                        }),
                      h('span', { className: `cr-badge ${opBadge}` }, file.op.toUpperCase()),
                      h('strong', { className: 'cr-review-file-path' }, file.path),
                      h('span', { className: 'cr-muted' }, `(${fileSelected}/${count} 块已选)`),
                    ),
                    h(
                      'div',
                      { className: 'cr-review-view-actions' },
                      !isCollapsed && (file.hunks.length > 0 || isMarkdown) &&
                        renderReviewModeSwitch(`${file.path} 的差异布局`, DIFF_LAYOUT_OPTIONS, diffLayout, (layout) => {
                          inline.clearSelection()
                          setSplitDiffFiles((current) => {
                            const next = new Set(current)
                            if (layout === 'split') next.add(file.path)
                            else next.delete(file.path)
                            return next
                          })
                        }),
                      !isCollapsed && isMarkdown &&
                        renderReviewModeSwitch(
                          `${file.path} 的 Markdown 显示方式`, MARKDOWN_VIEW_OPTIONS, isRendered ? 'rendered' : 'source',
                          (mode) => setMarkdownRendered(file.path, mode === 'rendered'),
                        ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'cr-btn cr-btn-xs',
                          'aria-expanded': !isCollapsed,
                          onClick: () => toggleCollapseFile(file.path),
                        },
                        isCollapsed ? '展开' : '折叠',
                      ),
                    ),
                  ),
                  !isCollapsed && isRendered && h(MarkdownRevisionPreview, { file, layout: diffLayout, marks }),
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
                              ),
                          ),
                        )
                      : file.hunks.map((hunk, hunkIdx) => {
                          const key = hunkKey(file.path, hunkIdx)
                          const isSel = selectedKeys.has(key)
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
                                ),
                            ),
                            !isRendered &&
                              (diffLayout === 'split'
                                ? renderSplitDiffLines(file, hunk, hunkIdx)
                                : renderUnifiedDiffLines(file, hunk)),
                          )
                        })),
                  !isCollapsed && renderLegacyAnnotations(file.path),
                )
              }),
            ),
      ),
      h(ReviewDiscussionDrawer, {
        active: inline.question && projectSessionId ? {
          ctx,
          sessionId: projectSessionId,
          projectRoot: data?.projectRoot ?? activeProjectRoot,
          annotation: inline.question,
          number: inline.question.number,
          onClose: inline.closeQuestion,
          onSaveComment: async (text: string) => {
            if (inline.question) await inline.saveQuestion(inline.question, text)
          },
          onJumpToSelection: () => {
            const id = inline.question?.annotationId
            if (id) inline.root.current?.querySelector(`[data-cr-annotation-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
          },
        } : null,
      }),
    ),
    inline.menu,
    inline.popup,
  )
}
