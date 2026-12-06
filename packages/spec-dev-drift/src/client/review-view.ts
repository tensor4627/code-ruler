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
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, XIcon } from './icons.ts'
import { isMarkdownReviewPath, MarkdownRevisionPreview } from './markdown-revision-preview.ts'
import { useReviewAnnotations } from './review-annotations.ts'
import { ReviewDiscussionDrawer } from './review-question-pane.ts'
import { useReviewReplacementMotion } from './review-replacement-motion.ts'
import { createReviewTextIndex, renderReviewSourceText, type ReviewTextMark } from './review-text-anchors.ts'
import { formatIsoShort, h, React, type ClientContext } from './runtime.ts'

export interface ReviewViewProps {
  readonly ctx: ClientContext
  readonly sessionId?: string
  readonly bindingSessionId?: string
  readonly openView?: (view: string, focus?: string) => void
}

const noAnnotations: readonly ReviewAnnotationDto[] = []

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
      return { label: '已生效', cls: 'cr-badge-green' }
    case 'approved':
      return { label: '已批准', cls: 'cr-badge-green' }
    case 'applying':
      return { label: '写入中', cls: 'cr-badge-amber' }
    case 'returned':
      return { label: '已退回', cls: 'cr-badge-amber' }
    case 'rejected':
      return { label: '已拒绝', cls: 'cr-badge-red' }
    case 'apply_conflict':
    case 'baseline_changed':
      return { label: '基线冲突', cls: 'cr-badge-red' }
    default:
      return { label: state, cls: 'cr-badge' }
  }
}

function decisionLabel(decision: string): string {
  switch (decision) {
    case 'approved':
    case 'approve':
      return '已批准'
    case 'returned':
    case 'return':
      return '已退回修订'
    case 'rejected':
    case 'reject':
      return '已拒绝'
    default:
      return decision
  }
}

function applyStatusBadgeInfo(status: string): { readonly label: string; readonly cls: string } {
  switch (status) {
    case 'applied':
    case 'succeeded':
    case 'committed':
      return { label: '已写入磁盘', cls: 'cr-badge-green' }
    case 'conflict':
    case 'failed':
      return { label: '写入冲突', cls: 'cr-badge-red' }
    case 'applying':
    case 'pending':
    case 'in_progress':
      return { label: '写入中', cls: 'cr-badge-amber' }
    default:
      return { label: status, cls: '' }
  }
}

function enabledReviewMenuItems(menu: HTMLDivElement | null): HTMLButtonElement[] {
  return Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])
}

function focusReviewMenuItem(menu: HTMLDivElement | null, position: 'first' | 'last'): void {
  const items = enabledReviewMenuItems(menu)
  const item = position === 'last' ? items.at(-1) : items[0]
  item?.focus({ preventScroll: true })
}

function fileOpBadgeInfo(op: string): { readonly label: string; readonly cls: string } {
  switch (op) {
    case 'add':
      return { label: '新增', cls: 'cr-badge-green' }
    case 'delete':
      return { label: '删除', cls: 'cr-badge-red' }
    default:
      return { label: '修改', cls: 'cr-badge-blue' }
  }
}

function formatHunkRange(hunk: DiffHunkDto): string {
  const start = hunk.newCount > 0 ? hunk.newStart : hunk.oldStart
  const count = hunk.newCount > 0 ? hunk.newCount : hunk.oldCount
  const end = Math.max(start, start + Math.max(0, count - 1))
  return start === end ? `第 ${start} 行` : `第 ${start}–${end} 行`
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
    options.map((option) =>
      h(
        'button',
        {
          key: option.value,
          type: 'button',
          className: `cr-tab${option.value === value ? ' is-active' : ''}`,
          'aria-pressed': option.value === value,
          onClick: () => select(option.value),
        },
        option.label,
      ),
    ),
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
  const [moreMenuOpen, setMoreMenuOpen] = React.useState(false)
  const moreMenuRef = React.useRef<HTMLDivElement | null>(null)
  const moreTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const moreInitialFocus = React.useRef<'first' | 'last'>('first')
  const currentReview = React.useRef<ReviewViewDto | null>(null)
  const contentRoot = React.useRef<HTMLElement | null>(null)
  const captureReplacementMotion = useReviewReplacementMotion(contentRoot, replacement)
  const requestGeneration = React.useRef(0)
  const selectedReviewDigest = React.useRef<string | undefined>(undefined)

  React.useLayoutEffect(() => {
    if (!moreMenuOpen) return
    focusReviewMenuItem(moreMenuRef.current, moreInitialFocus.current)
  }, [moreMenuOpen])

  React.useEffect(() => {
    if (!moreMenuOpen) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && moreMenuRef.current?.contains(event.target)) return
      setMoreMenuOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [moreMenuOpen])

  const closeMoreMenu = () => {
    setMoreMenuOpen(false)
    moreTriggerRef.current?.focus({ preventScroll: true })
  }

  const handleMoreMenuKeys = (event: KeyboardEvent) => {
    if (!moreMenuOpen) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeMoreMenu()
      return
    }
    if (event.target === moreTriggerRef.current) return

    const items = enabledReviewMenuItems(moreMenuRef.current)
    const index = items.findIndex((item) => item === event.target)
    if (index < 0) return

    let nextIndex: number
    switch (event.key) {
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = items.length - 1
        break
      case 'ArrowDown':
        nextIndex = (index + 1) % items.length
        break
      case 'ArrowUp':
        nextIndex = (index + items.length - 1) % items.length
        break
      default:
        return
    }
    event.preventDefault()
    items[nextIndex]?.focus({ preventScroll: true })
  }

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
  const applyStatus = activeReview?.applyOperation && applyStatusBadgeInfo(activeReview.applyOperation.status)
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
      if (previous?.activeReview?.proposalId !== annotation.proposalId ||
          previous.activeReview.revision !== annotation.revision) return previous
      const exists = previous.annotations.some((item) => item.annotationId === annotation.annotationId)
      return {
        ...previous,
        annotations: exists
          ? previous.annotations.map((item) => (item.annotationId === annotation.annotationId ? annotation : item))
          : [...previous.annotations, annotation],
      }
    })
  }, [])
  const removeAnnotation = React.useCallback((id: string) => {
    setData((previous) => previous && ({ ...previous, annotations: previous.annotations.filter((item) => item.annotationId !== id) }))
  }, [])
  const reportAnnotationError = React.useCallback((err: unknown) => {
    setError(err instanceof Error ? err.message : String(err))
  }, [])
  const inline = useReviewAnnotations({
    review: activeReview,
    annotations: data?.annotations ?? noAnnotations,
    sessionId: projectSessionId,
    projectRoot: data?.projectRoot ?? activeProjectRoot,
    onChange: updateAnnotation,
    onRemove: removeAnnotation,
    onError: reportAnnotationError,
    enabled: isDecidable && !busy,
  })
  const marks = React.useMemo<ReviewTextMark[]>(() => inline.entries.flatMap((item) => (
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
  )), [inline.entries])
  const legacyAnnotations = React.useMemo(
    () => inline.entries.filter((item) => item.startOffset == null || item.unmatched || item.error),
    [inline.entries],
  )
  const allKeys = React.useMemo(() => (activeReview ? collectAllHunkKeys(activeReview) : new Set<string>()), [activeReview])
  const selectedCount = [...selectedKeys].filter((key) => allKeys.has(key)).length
  const totalCount = allKeys.size
  const allSelected = totalCount > 0 && selectedCount === totalCount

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
      item.unmatched ? `#${item.number} · 原选区已变化` : `#${item.number} ${item.comment.slice(0, 48)}`,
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

  const handleApprovePrimary = async () => {
    if (!activeReview || selectedCount === 0) return
    setBusy(true)
    setError(null)
    setBanner(null)
    try {
      if (allSelected) {
        const res = await postReviewAction({
          action: 'approve_all',
          sessionId: projectSessionId,
          projectRoot: data?.projectRoot ?? activeProjectRoot,
          proposalId: activeReview.proposalId,
          revision: activeReview.revision,
          digest: activeReview.reviewDigest,
        })
        setBanner(`已批准并应用全部修改（更新 ${res.apply?.filesWrittenCount ?? 0} 个文件）。`)
      } else {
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
        setBanner(
          res.remainingHunkCount > 0
            ? `已应用 ${res.appliedHunkCount} 处修改，其余 ${res.remainingHunkCount} 处已自动重算为下一版待审。`
            : `已批准并应用 ${res.appliedHunkCount} 处修改。`,
        )
      }
      await loadReviews(activeReview.proposalId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleReturnToSpec = async () => {
    if (!activeReview) return
    closeMoreMenu()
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
    } catch (err) {
      reportAnnotationError(err)
    } finally {
      setBusy(false)
    }
  }

  const renderDiffLineBody = (file: ReviewFileDto, line: DiffLineDto, side: 'old' | 'new', includeAlternate = false) => {
    const lineNumber = side === 'old' ? line.oldLine : line.newLine
    const alternate = includeAlternate && side === 'new' && line.oldLine !== null ? createReviewTextIndex(file, 'old') : undefined
    return h(
      'div',
      { className: 'cr-diff-line-body' },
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
      { className: 'cr-diff-comparison', role: 'region', tabIndex: 0, 'aria-label': `第 ${hunkIdx + 1} 处修改左右对照` },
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

  const actionsDisabled = busy || inline.processingCount > 0 || inline.dispatching

  return h(
    'div',
    { className: 'cr-review-shell' },
    error && h(
      'div',
      { className: 'cr-review-notice is-error', role: 'alert' },
      h('span', null, error),
      h(
        'div',
        { style: { display: 'flex', gap: '6px' } },
        h('button', { type: 'button', className: 'cr-btn cr-btn-xs', onClick: () => void loadReviews(activeReview?.proposalId) }, '重试'),
        h('button', { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-ghost', onClick: () => setError(null) }, '关闭'),
      ),
    ),
    banner && h(
      'div',
      { className: 'cr-review-notice', role: 'status' },
      h('span', null, banner),
      h('button', { type: 'button', className: 'cr-btn cr-btn-xs cr-btn-ghost', onClick: () => setBanner(null) }, '关闭'),
    ),
    isDecidable &&
      activeReview &&
      h(
        'div',
        { className: 'cr-review-actionbar' },
        h(
          'span',
          { className: 'cr-review-action-summary', role: 'status' },
          h('span', null, `已选 ${selectedCount} / ${totalCount} 处修改`),
          inline.readyCount > 0 && h('span', { className: 'cr-badge cr-badge-amber' }, `${inline.readyCount} 条待处理批注`),
        ),
        h(
          'div',
          { className: 'cr-review-action-buttons', role: 'group', 'aria-label': '提案审阅操作' },
          h(
            'button',
            {
              type: 'button',
              className: `cr-btn cr-btn-xs${inline.readyCount > 0 || inline.processingCount > 0 ? ' cr-btn-amber' : ''}`,
              disabled: actionsDisabled || inline.readyCount === 0,
              title: inline.readyCount === 0 ? '划选正文添加批注后可批量处理' : undefined,
              onClick: () => void inline.process(),
            },
            inline.processingCount
              ? `正在处理批注 (${inline.processingCount})`
              : inline.readyCount > 0
                ? `处理所有批注 (${inline.readyCount})`
                : '处理所有批注',
          ),
          h(
            'button',
            {
              type: 'button',
              className: `cr-btn cr-btn-xs ${allSelected ? 'cr-btn-green' : 'cr-btn-primary'}`,
              disabled: actionsDisabled || selectedCount === 0,
              onClick: () => void handleApprovePrimary(),
            },
            h(CheckIcon, { size: 12 }),
            allSelected ? `批准并应用 (${totalCount})` : `批准已选 (${selectedCount}/${totalCount})`,
          ),
          h(
            'div',
            {
              className: 'cr-menu-wrap',
              ref: moreMenuRef,
              onKeyDown: handleMoreMenuKeys,
              onBlur: (event: FocusEvent) => {
                if (event.relatedTarget instanceof Node && moreMenuRef.current?.contains(event.relatedTarget)) return
                setMoreMenuOpen(false)
              },
            },
            h(
              'button',
              {
                type: 'button',
                className: 'cr-btn cr-btn-xs cr-btn-ghost',
                'aria-expanded': moreMenuOpen,
                'aria-haspopup': 'menu',
                disabled: actionsDisabled,
                ref: moreTriggerRef,
                onClick: () => {
                  moreInitialFocus.current = 'first'
                  setMoreMenuOpen((open) => !open)
                },
                onKeyDown: (event: KeyboardEvent) => {
                  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                  event.preventDefault()
                  moreInitialFocus.current = event.key === 'ArrowUp' ? 'last' : 'first'
                  if (moreMenuOpen) {
                    focusReviewMenuItem(moreMenuRef.current, moreInitialFocus.current)
                  } else {
                    setMoreMenuOpen(true)
                  }
                },
              },
              '更多',
              h(ChevronDownIcon, { size: 12 }),
            ),
            moreMenuOpen &&
              h(
                'div',
                { className: 'cr-dropdown-menu', role: 'menu', 'aria-label': '更多审阅操作' },
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    tabIndex: -1,
                    className: 'cr-dropdown-item',
                    disabled: allSelected,
                    onClick: () => {
                      setSelectedKeys(collectAllHunkKeys(activeReview))
                      closeMoreMenu()
                    },
                  },
                  '全选所有修改',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    tabIndex: -1,
                    className: 'cr-dropdown-item',
                    disabled: selectedCount === 0,
                    onClick: () => {
                      setSelectedKeys(new Set())
                      closeMoreMenu()
                    },
                  },
                  '取消全选',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    tabIndex: -1,
                    className: 'cr-dropdown-item',
                    style: { color: 'var(--cr-amber-fg)' },
                    onClick: () => void handleReturnToSpec(),
                  },
                  '仅记录退回',
                ),
              ),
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
                h(
                  'span',
                  { className: `cr-chevron-rot${proposalRailExpanded ? ' is-rotated' : ''}` },
                  h(ChevronRightIcon, { size: 13 }),
                ),
              )
            : h('div', { className: 'cr-proposal-rail-empty cr-muted' }, loading ? '加载中…' : '暂无提案'),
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
                    h('span', null, `${proposal.fileCount} 个文件 · ${proposal.hunkCount} 处修改${annotationCount > 0 ? ` · ${annotationCount} 条批注` : ''}`),
                    h('span', { style: { fontFamily: 'var(--cr-font-mono)', opacity: 0.72 } }, `#${proposal.shortCode}`),
                  ),
                ),
              )
            }),
          ),
        ),
      ),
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
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                    h('div', { className: 'cr-skeleton', style: { width: '36%' } }),
                    h('div', { className: 'cr-skeleton', style: { width: '72%' } }),
                  )
                : data?.projectRoot
                  ? '暂无待审阅的规范修改。规范草案生成后会自动出现在这里。'
                  : '在项目会话中打开审阅，即可查看该项目的规范提案。',
            )
          : h(
              'div',
              { key: activeReview.proposalId, className: 'cr-view-enter' },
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
                    h('span', { className: 'cr-muted', style: { fontWeight: 400 } }, `v${activeReview.revision} · ${formatIsoShort(activeReview.updatedAt)}`),
                  ),
                ),
                h('div', { style: { color: 'var(--cr-text-secondary)' } }, activeReview.rationale),
                activeReview.decision &&
                  h(
                    'div',
                    { style: { marginTop: '10px', padding: '7px 10px', borderRadius: 'var(--cr-radius-sm)', background: 'var(--cr-surface-subtle)', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    h('strong', null, decisionLabel(activeReview.decision.decision)),
                    h('span', { className: 'cr-muted' }, formatIsoShort(activeReview.decision.decidedAt)),
                    applyStatus && h('span', { className: `cr-badge ${applyStatus.cls}` }, applyStatus.label),
                  ),
                h(
                  'details',
                  { className: 'cr-tech-details' },
                  h('summary', null, '审计详情'),
                  h(
                    'div',
                    { className: 'cr-tech-details-body' },
                    `提案：${activeReview.proposalId}@v${activeReview.revision} (#${activeReview.shortCode})\n证据版本：${activeReview.evidenceVersion}\n摘要：${activeReview.reviewDigest}`,
                  ),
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
                const opBadge = fileOpBadgeInfo(file.op)

                return h(
                  'div',
                  { key: file.path, className: `cr-file-card${isCollapsed ? ' is-collapsed' : ''}` },
                  h(
                    'div',
                    { className: 'cr-file-hdr' },
                    h(
                      'div',
                      { className: 'cr-review-file-info' },
                      isDecidable &&
                        h('input', {
                          type: 'checkbox',
                          'aria-label': `选择文件 ${file.path} 的全部修改`,
                          checked: fileSelected === count,
                          onChange: (e: any) => toggleFileAll(file, Boolean(e.target.checked)),
                        }),
                      h('span', { className: `cr-badge ${opBadge.cls}` }, opBadge.label),
                      h('strong', { className: 'cr-review-file-path' }, file.path),
                      isDecidable && count > 1 && h('span', { className: 'cr-muted' }, `${fileSelected}/${count}`),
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
                          `${file.path} 的 Markdown 显示方式`,
                          MARKDOWN_VIEW_OPTIONS,
                          isRendered ? 'rendered' : 'source',
                          (mode) => setMarkdownRendered(file.path, mode === 'rendered'),
                        ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'cr-btn cr-btn-xs cr-btn-ghost',
                          'aria-expanded': !isCollapsed,
                          onClick: () => toggleCollapseFile(file.path),
                        },
                        h(
                          'span',
                          { className: `cr-chevron-rot${isCollapsed ? '' : ' is-rotated'}` },
                          h(ChevronDownIcon, { size: 12 }),
                        ),
                        isCollapsed ? '展开' : '收起',
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'cr-collapse-body', 'aria-hidden': isCollapsed, inert: isCollapsed },
                    h(
                      'div',
                      { className: 'cr-collapse-inner' },
                      isRendered && h(MarkdownRevisionPreview, { file, layout: diffLayout, marks }),
                      file.hunks.length === 0
                        ? h(
                            'div',
                            { className: 'cr-hunk-box' },
                            h(
                              'div',
                              { className: 'cr-hunk-bar' },
                              h('span', null, file.op === 'add' ? '新增文件' : '删除文件'),
                              isDecidable &&
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: `cr-btn cr-btn-xs${selectedKeys.has(hunkKey(file.path, 0)) ? ' cr-btn-green' : ''}`,
                                    onClick: () => toggleHunk(file.path, 0),
                                  },
                                  selectedKeys.has(hunkKey(file.path, 0)) ? h(CheckIcon, { size: 12 }) : h(XIcon, { size: 12 }),
                                  selectedKeys.has(hunkKey(file.path, 0)) ? '接受' : '暂不接受',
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
                                h('span', null, `第 ${hunkIdx + 1} 处修改 · ${formatHunkRange(hunk)}`),
                                isDecidable &&
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: `cr-btn cr-btn-xs${isSel ? ' cr-btn-green' : ''}`,
                                      onClick: () => toggleHunk(file.path, hunkIdx),
                                    },
                                    isSel ? h(CheckIcon, { size: 12 }) : h(XIcon, { size: 12 }),
                                    isSel ? '接受' : '暂不接受',
                                  ),
                              ),
                              !isRendered &&
                                (diffLayout === 'split'
                                  ? renderSplitDiffLines(file, hunk, hunkIdx)
                                  : renderUnifiedDiffLines(file, hunk)),
                            )
                          }),
                      renderLegacyAnnotations(file.path),
                    ),
                  ),
                )
              }),
            ),
      ),
      h(ReviewDiscussionDrawer, {
        active: inline.question && projectSessionId
          ? {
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
            }
          : null,
      }),
    ),
    inline.menu,
    inline.popup,
  )
}
