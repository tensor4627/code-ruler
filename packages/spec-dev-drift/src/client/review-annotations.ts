import { postReviewAnnotate, type ReviewAnnotationDto, type ReviewViewDto } from './api.ts'
import { h, isPrimarySubmitShortcut, React } from './runtime.ts'
import { readReviewTextSelection } from './review-text-anchors.ts'
import { reviewQuestionParagraph } from './markdown-revision-preview.ts'

type Selection = NonNullable<ReturnType<typeof readReviewTextSelection>>
type AnnotationKind = 'mark' | 'note' | 'question'
type Point = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>

export function numberedReviewAnnotations(annotations: readonly ReviewAnnotationDto[]) {
  const entries: Array<ReviewAnnotationDto & { readonly colorIndex: number; readonly number: number }> = []
  annotations.forEach((annotation, index) => {
    if (annotation.status === 'open' || annotation.status === 'queued' || annotation.status === 'processing') {
      entries.push({ ...annotation, colorIndex: (annotation.colorIndex ?? index) % 8, number: entries.length + 1 })
    }
  })
  return entries
}

function positionPopup(rect: Point, width: number, height: number) {
  const margin = 8
  const maxWidth = Math.min(width, window.innerWidth - margin * 2)
  const left = Math.max(margin, Math.min(window.innerWidth - maxWidth - margin, (rect.left + rect.right - maxWidth) / 2))
  const top = rect.top - height < margin
    ? Math.min(window.innerHeight - height - margin, rect.bottom + margin)
    : rect.top - height - margin
  return { width: maxWidth, left, top: Math.max(margin, top) }
}

export function useReviewAnnotations({
  review,
  annotations,
  sessionId,
  projectRoot,
  onChange,
  onRemove,
  onError,
  enabled,
}: {
  readonly review: ReviewViewDto | null
  readonly annotations: readonly ReviewAnnotationDto[]
  readonly sessionId?: string
  readonly projectRoot?: string | null
  readonly onChange: (annotation: ReviewAnnotationDto) => void
  readonly onRemove: (id: string) => void
  readonly onError: (error: unknown) => void
  readonly enabled: boolean
}) {
  const root = React.useRef<HTMLElement | null>(null)
  const [selection, setSelection] = React.useState<Selection | null>(null)
  const [popover, setPopover] = React.useState<{ id: string; rect: Point } | null>(null)
  const [questionId, setQuestionId] = React.useState<string | null>(null)
  const [dispatching, setDispatching] = React.useState(false)
  const [unsaved, setUnsaved] = React.useState<ReadonlyMap<string, string>>(() => new Map())
  const draftText = React.useRef(new Map<string, string>())
  const saves = React.useRef(new Map<string, Promise<void>>())
  const creating = React.useRef(false)
  const sending = React.useRef(false)
  const entries = React.useMemo(() => numberedReviewAnnotations(annotations), [annotations])
  const annotation = popover ? entries.find(({ annotationId }) => annotationId === popover.id) : undefined
  const question = questionId ? entries.find(({ annotationId }) => annotationId === questionId) : undefined

  React.useEffect(() => {
    setSelection(null)
    setPopover(null)
    setQuestionId(null)
  }, [review?.proposalId])

  function setText(id: string, text: string) {
    draftText.current.set(id, text)
    setUnsaved(new Map(draftText.current))
  }

  function getText(item: ReviewAnnotationDto) {
    return draftText.current.get(item.annotationId) ?? item.comment
  }

  function save(item: ReviewAnnotationDto, text = getText(item), kind = item.kind === 'mark' && text.trim() ? 'note' : item.kind ?? 'note'): Promise<void> {
    const id = item.annotationId
    const previous = saves.current.get(id)
    if (!previous && item.comment === text && (item.kind ?? 'note') === kind) return Promise.resolve()
    const request = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
      const result = await postReviewAnnotate<{ annotation: ReviewAnnotationDto }>({
        action: 'update',
        sessionId, projectRoot, proposalId: item.proposalId,
        annotationId: id, comment: text, kind,
      })
      onChange(result.annotation)
      if (draftText.current.get(id) === text) {
        draftText.current.delete(id)
        setUnsaved(new Map(draftText.current))
      }
    })
    saves.current.set(id, request)
    const finished = () => {
      if (saves.current.get(id) === request) saves.current.delete(id)
    }
    void request.then(finished, finished)
    return request
  }

  function closePopover() {
    if (annotation && draftText.current.has(annotation.annotationId)) void save(annotation).catch(onError)
    setPopover(null)
  }

  function clearSelection() {
    if (!selection) return
    setSelection(null)
    const selectedText = root.current?.ownerDocument.getSelection()
    if (selectedText?.anchorNode && root.current?.contains(selectedText.anchorNode)) selectedText.removeAllRanges()
  }

  React.useEffect(() => {
    if (!selection && !popover) return
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return
      if (event.target.closest('.cr-review-selection-menu, .cr-review-note-popup')) return
      if (selection) setSelection(null)
      if (popover && !event.target.closest(`[data-cr-annotation-id="${CSS.escape(popover.id)}"]`)) closePopover()
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [selection, popover, annotation, onError])

  function select() {
    if (!enabled || !root.current || !review) return
    const selected = readReviewTextSelection(root.current, review.files)
    setSelection(selected)
    if (selected && popover) closePopover()
  }

  function openNote(id: string, rect: Point) {
    if (popover && popover.id !== id) closePopover()
    setSelection(null)
    setPopover({ id, rect })
  }

  async function create(kind: AnnotationKind) {
    if (!selection || !review || !enabled || creating.current) return
    creating.current = true
    const { rect, anchor } = selection
    setSelection(null)
    window.getSelection()?.removeAllRanges()
    try {
      const file = review.files.find(({ path }) => path === anchor.filePath)
      const target = kind === 'question' && file ? reviewQuestionParagraph(file, anchor) : anchor
      const result = await postReviewAnnotate<{ annotation: ReviewAnnotationDto }>({
        action: 'add',
        sessionId, projectRoot,
        proposalId: review.proposalId,
        revision: review.revision,
        kind,
        ...target,
        ...(kind === 'question' ? { focusStartOffset: anchor.startOffset, focusEndOffset: anchor.endOffset } : {}),
      })
      const item = result.annotation
      onChange(item)
      if (kind === 'note') openNote(item.annotationId, rect)
      if (kind === 'question') setQuestionId(item.annotationId)
    } catch (error) {
      onError(error)
    } finally {
      creating.current = false
    }
  }

  async function process(item?: ReviewAnnotationDto) {
    if (!review || sending.current) return
    sending.current = true
    setDispatching(true)
    try {
      const toSave = item ? [item] : entries
      await Promise.all(toSave
        .filter((entry) => draftText.current.has(entry.annotationId) || saves.current.has(entry.annotationId))
        .map((entry) => save(entry)))
      await postReviewAnnotate<{ ok: true; queued: number }>({
        action: item ? 'process' : 'process_all',
        sessionId, projectRoot,
        proposalId: review.proposalId,
        revision: review.revision,
        digest: review.reviewDigest,
        annotationId: item?.annotationId,
      })
      setPopover(null)
    } catch (error) {
      onError(error)
    } finally {
      sending.current = false
      setDispatching(false)
    }
  }

  async function remove(item: ReviewAnnotationDto) {
    try {
      await saves.current.get(item.annotationId)
      await postReviewAnnotate({
        action: 'delete',
        sessionId, projectRoot,
        proposalId: item.proposalId,
        annotationId: item.annotationId,
      })
      draftText.current.delete(item.annotationId)
      setUnsaved(new Map(draftText.current))
      setPopover(null)
      if (questionId === item.annotationId) setQuestionId(null)
      onRemove(item.annotationId)
    } catch (error) {
      onError(error)
    }
  }

  async function openDiscussion(item: ReviewAnnotationDto) {
    closePopover()
    try {
      if (item.kind !== 'question') await save(item, getText(item), 'question')
      setQuestionId(item.annotationId)
    } catch (error) {
      onError(error)
    }
  }

  function onMarkClick(event: { target: EventTarget | null; preventDefault(): void }) {
    if (!(event.target instanceof Element) || window.getSelection()?.type === 'Range') return
    const target = event.target.closest('[data-cr-annotation-id]')
    const id = target?.getAttribute('data-cr-annotation-id')
    if (!target || !id) return
    event.preventDefault()
    const item = entries.find(({ annotationId }) => annotationId === id)
    if (item?.kind === 'question') void openDiscussion(item)
    else openNote(id, target.getBoundingClientRect())
  }

  const popup = annotation && popover && h(
    'div',
    {
      className: 'cr-review-note-popup',
      style: positionPopup(popover.rect, 314, annotation.kind === 'mark' && !unsaved.has(annotation.annotationId) ? 105 : 184),
      role: 'dialog',
      'aria-label': `标记 ${annotation.number} 的批注`,
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === 'Escape') closePopover()
        if (!dispatching && annotation.status === 'open' && getText(annotation).trim() && isPrimarySubmitShortcut(event)) {
          event.preventDefault()
          void process(annotation)
        }
      },
    },
    h('div', { className: 'cr-review-note-heading' },
      h('strong', null, `#${annotation.number}`),
      annotation.status === 'processing' && h('span', { role: 'status' }, 'Spec 正在修改'),
      annotation.status === 'queued' && h('span', { role: 'status' }, '等待 Spec 修改'),
      h('button', { className: 'cr-btn cr-btn-xs', type: 'button', onClick: closePopover, 'aria-label': '收起批注' }, '×'),
    ),
    annotation.kind === 'mark' && !unsaved.has(annotation.annotationId)
      ? h('div', { className: 'cr-review-note-actions' },
          h('button', { className: 'cr-btn cr-btn-xs', type: 'button', disabled: !enabled, onClick: () => setText(annotation.annotationId, '') }, '写批注'),
          h('button', { className: 'cr-btn cr-btn-xs', type: 'button', disabled: !enabled, onClick: () => void openDiscussion(annotation) }, '讨论'),
          h('button', { className: 'cr-btn cr-btn-xs', type: 'button', disabled: !enabled, onClick: () => void remove(annotation) }, '删除标记'),
        )
      : h(React.Fragment, null,
          h('textarea', {
            className: 'cr-textarea',
            'aria-label': '批注内容',
            placeholder: '写下修改要求…',
            value: unsaved.get(annotation.annotationId) ?? annotation.comment,
            autoFocus: true,
            readOnly: !enabled || annotation.status !== 'open',
            onChange: (event: { target: HTMLTextAreaElement }) => setText(annotation.annotationId, event.target.value),
          }),
          annotation.error && h('div', { className: 'cr-review-note-error', role: 'alert' }, annotation.error),
          h('div', { className: 'cr-review-note-actions' },
            h('button', { className: 'cr-btn cr-btn-xs', type: 'button', disabled: !enabled || annotation.status !== 'open', onClick: () => void remove(annotation) }, '删除'),
            h('button', { className: 'cr-btn cr-btn-xs', type: 'button', disabled: !enabled || annotation.status !== 'open', onClick: () => void openDiscussion(annotation) }, '讨论'),
            h('button', {
              className: 'cr-btn cr-btn-xs cr-btn-primary',
              type: 'button',
              disabled: !enabled || dispatching || annotation.status !== 'open' || !getText(annotation).trim(),
              onClick: () => void process(annotation),
            }, '发送修改'),
          ),
        ),
  )
  const menu = selection && enabled && h(
    'div',
    {
      className: 'cr-review-selection-menu',
      style: positionPopup(selection.rect, 168, 36),
      role: 'group',
      'aria-label': '操作选中文字',
      onMouseDown: (event: MouseEvent) => event.preventDefault(),
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === 'Escape') setSelection(null)
      },
    },
    ...([['mark', '标记'], ['note', '批注'], ['question', '讨论']] as const).map(([kind, label]) =>
      h('button', { key: kind, type: 'button', onClick: () => void create(kind) }, label)),
  )

  return { root, entries, menu, popup, question, dispatching, process, select, clearSelection, openNote, onMarkClick,
    closeQuestion: () => setQuestionId(null),
    saveQuestion: (item: ReviewAnnotationDto, text: string) => {
      setText(item.annotationId, text)
      return save(item, text, 'question')
    },
    readyCount: entries.filter((entry) => entry.status === 'open' && getText(entry).trim()).length,
    processingCount: entries.filter((entry) => entry.status === 'processing' || entry.status === 'queued').length,
  }
}
