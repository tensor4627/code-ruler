import type { ReviewAnnotationDto } from './api.ts'
import { SafeMarkdownView } from './markdown-view.ts'
import {
  EMPTY_DISCUSSION, fetchDiscussion, postDiscussion,
  type DiscussionAction, type DiscussionMessage, type DiscussionModelRoute, type DiscussionSnapshot,
} from './review-discussion-api.ts'
import { useDiscussionModels, useDiscussionSendPreference } from './review-discussion-models.ts'
import { h, isPrimarySubmitShortcut, primaryModifierLabel, React, type ClientContext } from './runtime.ts'

export interface ReviewQuestionPaneProps {
  readonly ctx: ClientContext
  readonly sessionId: string
  readonly projectRoot?: string | null
  readonly closing?: boolean
  readonly annotation: ReviewAnnotationDto
  readonly number: number
  readonly onClose: () => void
  readonly onSaveComment: (text: string) => Promise<void>
  readonly onJumpToSelection?: () => void
}

interface TranscriptSelection {
  readonly text: string
  readonly top: number
  readonly left: number
}

const discussionDrafts = new Map<string, string>()

function setDiscussionDraft(key: string, text: string) {
  discussionDrafts.delete(key)
  if (!text) return
  discussionDrafts.set(key, text)
  if (discussionDrafts.size > 40) {
    const oldest = discussionDrafts.keys().next().value
    if (oldest) discussionDrafts.delete(oldest)
  }
}

function sendAction(preferred: 'queue' | 'steer', running: boolean, alternate = false): 'ask' | 'steer' {
  return running && (preferred === 'steer') !== alternate ? 'steer' : 'ask'
}

export function ReviewDiscussionDrawer({ active }: { readonly active: ReviewQuestionPaneProps | null }) {
  const [retained, setRetained] = React.useState(active)
  React.useLayoutEffect(() => {
    if (active) {
      setRetained(active)
      return
    }
    if (!retained) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      setRetained(null)
      return
    }
    const timer = window.setTimeout(() => setRetained(null), 230)
    return () => window.clearTimeout(timer)
  }, [active, retained])
  const visible = active ?? retained
  return h('div', {
    className: 'cr-review-discussion-drawer',
    'data-discussion-open': active ? 'true' : 'false',
    'aria-hidden': !active,
    inert: !active,
  }, visible && h(ReviewQuestionPane, { ...visible, key: visible.annotation.annotationId, closing: !active }))
}

export function ReviewQuestionPane({
  ctx, sessionId, projectRoot, annotation, number, closing, onClose, onSaveComment, onJumpToSelection,
}: ReviewQuestionPaneProps) {
  const key = sessionId + '/' + annotation.annotationId
  const [draft, setDraft] = React.useState(() => discussionDrafts.get(key) ?? '')
  const draftRef = React.useRef(draft)
  const [discussion, setDiscussion] = React.useState<DiscussionSnapshot>(EMPTY_DISCUSSION)
  const [loading, setLoading] = React.useState(true)
  const [sending, setSending] = React.useState(false)
  const [questionError, setQuestionError] = React.useState<string | null>(null)
  const [model, setModel] = React.useState<DiscussionModelRoute | null | undefined>(undefined)
  const [modelOpen, setModelOpen] = React.useState(false)
  const [sendMenuOpen, setSendMenuOpen] = React.useState(false)
  const models = useDiscussionModels({ ctx, sessionId, projectRoot, enabled: modelOpen || Boolean(model) })
  const preferredSend = useDiscussionSendPreference(ctx)
  const [noteText, setNoteText] = React.useState(annotation.comment)
  const [noteOpen, setNoteOpen] = React.useState(false)
  const [noteError, setNoteError] = React.useState<string | null>(null)
  const [selectionMenu, setSelectionMenu] = React.useState<TranscriptSelection | null>(null)
  const pane = React.useRef<HTMLElement | null>(null)
  const transcript = React.useRef<HTMLDivElement | null>(null)
  const noteInput = React.useRef<HTMLTextAreaElement | null>(null)
  const menu = React.useRef<HTMLButtonElement | null>(null)
  const dispatching = React.useRef(false)
  const requests = React.useRef(0)
  const fetched = React.useRef(false)
  const composerMenus = React.useRef<HTMLElement | null>(null)
  const mounted = React.useRef(true)
  const stayAtBottom = React.useRef(true)
  const note = React.useRef({
    text: annotation.comment,
    saved: annotation.comment,
    saving: null as Promise<boolean> | null,
  })
  const saveCallback = React.useRef(onSaveComment)
  saveCallback.current = onSaveComment

  function setNote(value: string) {
    note.current.text = value
    setNoteText(value)
  }

  async function saveNote(): Promise<boolean> {
    const state = note.current
    if (state.saving) return state.saving
    if (state.text === state.saved) return true
    state.saving = (async () => {
      try {
        while (state.text !== state.saved) {
          const text = state.text
          await saveCallback.current(text)
          state.saved = text
        }
        if (mounted.current) setNoteError(null)
        return true
      } catch (error) {
        if (mounted.current) {
          setNoteError(error instanceof Error ? error.message : String(error))
          setNoteOpen(true)
        }
        return false
      }
    })()
    try {
      return await state.saving
    } finally {
      state.saving = null
    }
  }

  React.useEffect(() => {
    const state = note.current
    if (state.text === state.saved && !state.saving) {
      state.saved = annotation.comment
      setNote(annotation.comment)
    }
  }, [annotation.comment])

  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      void saveNote()
    }
  }, [])

  function changeDraft(text: string) {
    draftRef.current = text
    setDraft(text)
    setDiscussionDraft(key, text)
  }

  React.useEffect(() => {
    if (closing) return
    const abort = new AbortController()
    let requesting = false
    const refresh = async () => {
      if (requesting || dispatching.current || document.visibilityState === 'hidden') return
      requesting = true
      const generation = ++requests.current
      try {
        const next = await fetchDiscussion({ sessionId, annotationId: annotation.annotationId }, abort.signal)
        if (!abort.signal.aborted && generation === requests.current) {
          setDiscussion(next)
          if (!fetched.current) {
            fetched.current = true
            setQuestionError(null)
          }
        }
      } catch (error) {
        if (!abort.signal.aborted && generation === requests.current && !fetched.current) {
          setQuestionError(error instanceof Error ? error.message : String(error))
        }
      } finally {
        requesting = false
        if (!abort.signal.aborted && generation === requests.current) setLoading(false)
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), discussion.running ? 240 : 1400)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      abort.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [sessionId, annotation.annotationId, closing, discussion.running])

  React.useEffect(() => {
    const area = transcript.current
    if (area && stayAtBottom.current) area.scrollTop = area.scrollHeight
  }, [discussion])

  React.useEffect(() => {
    if (!modelOpen && !sendMenuOpen) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && composerMenus.current?.contains(event.target)) return
      setModelOpen(false)
      setSendMenuOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [modelOpen, sendMenuOpen])

  React.useEffect(() => {
    if (!selectionMenu) return
    const dismiss = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setSelectionMenu(null)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [selectionMenu])

  async function submit(action: DiscussionAction, turnId?: string) {
    const question = draftRef.current.trim()
    const needsText = action !== 'cancel' && action !== 'resume'
    if (dispatching.current || closing || (needsText && (!question || annotation.status !== 'open'))) return
    if (action === 'edit' && !await saveNote()) return
    if (dispatching.current) return
    dispatching.current = true
    ++requests.current
    setSending(true)
    setQuestionError(null)
    setSendMenuOpen(false)
    try {
      if (needsText) stayAtBottom.current = true
      const next = await postDiscussion({
        sessionId,
        annotationId: annotation.annotationId,
        action,
        ...(needsText ? { question, model } : {}),
        ...(turnId ? { turnId } : {}),
      })
      if (mounted.current) setDiscussion(next)
      if (needsText && draftRef.current.trim() === question) {
        if (mounted.current) changeDraft('')
        else setDiscussionDraft(key, '')
      }
    } catch (error) {
      if (mounted.current) setQuestionError(error instanceof Error ? error.message : String(error))
    } finally {
      dispatching.current = false
      if (mounted.current) setSending(false)
    }
  }

  function readTranscriptSelection() {
    const selected = window.getSelection()
    const area = transcript.current
    const surface = pane.current
    if (!selected || !surface || !area || selected.isCollapsed || selected.rangeCount !== 1) {
      setSelectionMenu(null)
      return
    }
    const range = selected.getRangeAt(0)
    const text = selected.toString().trim()
    if (!text || !area.contains(range.startContainer) || !area.contains(range.endContainer)) {
      setSelectionMenu(null)
      return
    }
    const rect = range.getBoundingClientRect()
    const boundary = surface.getBoundingClientRect()
    const left = Math.max(8, Math.min(rect.left - boundary.left, boundary.width - 132))
    const top = Math.max(8, Math.min(rect.top - boundary.top > 42
      ? rect.top - boundary.top - 36
      : rect.bottom - boundary.top + 6, boundary.height - 44))
    setSelectionMenu({ text, top, left })
  }

  function addSelectionToNote() {
    if (!selectionMenu) return
    setNote([note.current.text.trimEnd(), selectionMenu.text].filter(Boolean).join('\n\n'))
    setSelectionMenu(null)
    window.getSelection()?.removeAllRanges()
    setNoteOpen(true)
    void saveNote()
  }

  async function close() {
    if (await saveNote()) onClose()
  }

  function renderMessage(message: DiscussionMessage) {
    const isUser = message.role === 'user'
    return h(
      'div', { key: message.id, className: 'cr-question-turn' },
      message.text && (isUser
        ? h('p', { className: 'cr-question-user' }, message.text)
        : h(
            'div',
            { className: 'cr-question-answer', 'aria-label': 'Spec 的回答' },
            h(SafeMarkdownView, { source: message.text, className: 'cr-md-inline' }),
          )),
      isUser && message.steering.map((text, index) => h(
        'p', { className: 'cr-question-user cr-question-guidance', key: index }, h('small', null, '引导'), text,
      )),
      isUser && message.state === 'queued' && h(
        'div', { className: 'cr-question-queue-status' },
        h('span', null, '等待续接'),
        h('button', {
          type: 'button', disabled: sending, className: 'cr-btn cr-btn-xs',
          onClick: () => void submit('cancel', message.turnId),
        }, '取消'),
      ),
      message.state === 'running' && !isUser && !message.text &&
        h(
          'span',
          { className: 'cr-question-typing', role: 'status' },
          'Spec 正在回复',
          h('span', { className: 'cr-typing-dots', 'aria-hidden': true }, h('span', null), h('span', null), h('span', null)),
        ),
      message.state === 'stopped' && !isUser && h('span', { className: 'cr-question-typing' }, '已停止'),
      !isUser && message.error && h('p', { className: 'cr-question-error', role: 'status' }, message.error),
    )
  }

  const activeModel = models.providers.find((item) => item.id === model?.provider)?.models.find((item) => item.id === model?.model)
  const modelLabel = activeModel?.name || model?.model || 'Spec 默认模型'
  const modelValue = model ? JSON.stringify([model.provider, model.model]) : ''
  const canSteer = discussion.running && discussion.messages.some((item) => item.turnId === discussion.activeTurnId && item.action === 'ask')
  const submitAction = sendAction(preferredSend, canSteer)
  const submitLabel = discussion.running ? submitAction === 'steer' ? '引导' : '排队续接' : '发送讨论'
  const canSend = !closing && !sending && annotation.status === 'open' && Boolean(draft.trim())
  const startLine = annotation.focusLineNumber ?? annotation.lineNumber
  const endLine = annotation.focusEndLineNumber ?? annotation.endLineNumber ?? startLine
  const referenceLines = startLine
    ? `#L${startLine}${endLine && endLine !== startLine ? `-L${endLine}` : ''}`
    : ''
  const referenceText = `${annotation.filePath}${referenceLines}`

  return h(
    'aside',
    {
      ref: pane,
      className: 'cr-review-question-pane',
      'aria-label': 'Spec 讨论',
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        if (modelOpen || sendMenuOpen) { setModelOpen(false); setSendMenuOpen(false) }
        else if (selectionMenu) setSelectionMenu(null)
        else if (noteOpen) {
          setNoteOpen(false)
          noteInput.current?.blur()
          void saveNote()
        } else void close()
      },
    },
    h(
      'header', { className: 'cr-question-header' },
      h('span', { className: 'cr-question-title' }, 'Spec 讨论'),
      onJumpToSelection
        ? h('button', { type: 'button', className: 'cr-question-reference', onClick: onJumpToSelection, title: referenceText }, referenceText)
        : h('span', { className: 'cr-question-reference', title: referenceText }, referenceText),
      h(
        'button',
        { className: 'cr-question-close', type: 'button', 'aria-label': '关闭 Spec 讨论', title: '关闭', onClick: () => void close() },
        '×',
      ),
    ),
    h(
      'section',
      {
        className: 'cr-question-note',
        'data-note-open': noteOpen ? 'true' : undefined,
        onPointerEnter: (event: PointerEvent) => { if (event.pointerType === 'mouse') setNoteOpen(true) },
        onPointerLeave: () => {
          if (document.activeElement !== noteInput.current) {
            setNoteOpen(false)
            void saveNote()
          }
        },
        onBlur: (event: FocusEvent) => {
          if (event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget)) return
          setNoteOpen(false)
          void saveNote()
        },
      },
      h(
        'button',
        {
          className: 'cr-question-note-toggle',
          type: 'button',
          'aria-expanded': noteOpen,
          onClick: () => {
            if (!noteOpen) setNoteOpen(true)
            else noteInput.current?.focus()
          },
        },
        h('span', null, `批注 ${number}`),
        h('span', { className: 'cr-question-note-preview' }, noteText.replace(/\s+/g, ' ').trim()),
        h('span', { className: 'cr-question-note-chevron', 'aria-hidden': true }),
      ),
      h(
        'div', { className: 'cr-question-note-drawer', inert: !noteOpen },
        h(
          'div', { className: 'cr-question-note-drawer-body' },
          h('textarea', {
            ref: noteInput,
            value: noteText,
            rows: 3,
            'aria-label': `批注 ${number}`,
            placeholder: '输入批注意见',
            className: 'cr-question-note-input',
            tabIndex: noteOpen ? 0 : -1,
            readOnly: annotation.status !== 'open',
            onChange: (event: { target: HTMLTextAreaElement }) => setNote(event.target.value),
          }),
          noteError ? h('p', { className: 'cr-question-error', role: 'alert' }, noteError) : null,
        ),
      ),
    ),
    h(
      'div',
      {
        className: 'cr-question-transcript',
        ref: transcript,
        tabIndex: 0,
        role: 'region',
        'aria-label': 'Spec 对话',
        onMouseUp: readTranscriptSelection,
        onKeyUp: (event: KeyboardEvent) => { if (event.shiftKey) readTranscriptSelection() },
        onScroll: (event: Event) => {
          const area = event.currentTarget as HTMLDivElement
          stayAtBottom.current = area.scrollHeight - area.scrollTop - area.clientHeight < 56
          setSelectionMenu(null)
        },
      },
      loading ? h('div', { className: 'cr-question-typing', role: 'status' }, '正在读取讨论…') : null,
      discussion.messages.map(renderMessage),
      discussion.paused && discussion.queued > 0 && h('div', { className: 'cr-question-queue-status' },
        h('span', { role: 'status' }, `已暂停，${discussion.queued} 条等待续接`),
        h('button', {
          type: 'button', className: 'cr-btn cr-btn-xs', disabled: sending || annotation.status !== 'open',
          onClick: () => void submit('resume'),
        }, '继续'),
      ),
      (annotation.status === 'queued' || annotation.status === 'processing') && h('div', { className: 'cr-question-typing', role: 'status' }, '正在处理对应批注…'),
      annotation.error && h('p', { className: 'cr-question-error', role: 'alert' }, annotation.error),
      questionError ? h('p', { className: 'cr-question-error', role: 'status' }, questionError) : null,
    ),
    selectionMenu ? h(
      'button',
      {
        ref: menu,
        className: 'cr-question-selection-menu',
        type: 'button',
        style: { insetBlockStart: selectionMenu.top, insetInlineStart: selectionMenu.left },
        onMouseDown: (event: MouseEvent) => event.preventDefault(),
        onClick: addSelectionToNote,
      },
      '添加到批注',
    ) : null,
    h(
      'form', {
        className: 'cr-question-composer',
        onSubmit: (event: Event) => { event.preventDefault(); void submit(submitAction) },
      },
      h('textarea', {
        className: 'cr-question-prompt',
        rows: 2,
        value: draft,
        maxLength: 8000,
        'aria-label': '讨论这一处',
        placeholder: '讨论这一处，或直接说明要怎样修改',
        readOnly: annotation.status !== 'open',
        onChange: (event: { target: HTMLTextAreaElement }) => changeDraft(event.target.value),
        onKeyDown: (event: KeyboardEvent) => {
          if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
          event.preventDefault()
          void submit(sendAction(preferredSend, canSteer, isPrimarySubmitShortcut(event)))
        },
      }),
      h(
        'div', { className: 'cr-question-composer-actions', ref: composerMenus },
        h('div', { className: 'cr-question-picker' },
          h('button', {
            type: 'button', className: 'cr-question-select-trigger', 'aria-label': '临时选择讨论模型',
            'aria-expanded': modelOpen, title: modelLabel,
            onClick: () => { setSendMenuOpen(false); setModelOpen(!modelOpen) },
          }, modelLabel),
          modelOpen && h('div', { className: 'cr-question-flyout', role: 'group', 'aria-label': '临时模型设置' },
            h('label', null, h('span', null, '临时模型'), h('select', {
              className: 'cr-select', 'aria-label': '讨论模型', value: modelValue,
              onChange: (event: { target: HTMLSelectElement }) => {
                if (!event.target.value) { setModel(null); return }
                const [provider, id] = JSON.parse(event.target.value) as [string, string]
                setModel({ provider, model: id })
              },
            }, h('option', { value: '' }, 'Spec 默认模型'), models.providers.filter((group) => group.models.length > 0).map((group) =>
              h('optgroup', { key: group.id, label: group.name }, group.models.map((item) =>
                h('option', { key: item.id, value: JSON.stringify([group.id, item.id]) }, item.name || item.id),
              )),
            ))),
            model && activeModel && activeModel.efforts.length > 0 && h('label', null, h('span', null, '推理档位'),
              h('select', {
                className: 'cr-select', 'aria-label': '讨论推理档位', value: model.reasoningEffort ?? '',
                onChange: (event: { target: HTMLSelectElement }) => setModel({
                  provider: model.provider, model: model.model,
                  ...(event.target.value ? { reasoningEffort: event.target.value } : {}),
                }),
              }, h('option', { value: '' }, '模型默认'), activeModel.efforts.map((effort) => h('option', { key: effort, value: effort }, effort))),
            ),
            models.loading && h('span', { className: 'cr-question-typing', role: 'status' }, '正在读取模型…'),
            models.error && h('span', { className: 'cr-question-error', role: 'alert' }, models.error),
          ),
        ),
        h('div', { className: 'cr-question-send-actions' },
          h('button', {
            className: 'cr-question-edit-send', type: 'button', disabled: !canSend,
            title: '把这条消息作为对应批注的修改要求',
            onClick: () => void submit('edit'),
          }, '发送修改'),
          discussion.running && h('button', {
            className: 'cr-question-send is-stopping', type: 'button', disabled: sending,
            'aria-label': '停止回复', title: '停止回复',
            onClick: () => void submit('cancel', discussion.activeTurnId ?? undefined),
          }, h('span', { 'aria-hidden': true })),
          h('div', { className: 'cr-question-picker cr-question-send-picker' },
            h('button', {
              className: 'cr-question-send', type: discussion.running ? 'button' : 'submit', disabled: !canSend,
              'aria-label': submitLabel, title: submitLabel,
              ...(discussion.running ? { onClick: () => void submit(submitAction) } : {}),
            }, h('span', { 'aria-hidden': true }, '↑')),
            canSteer && h('button', {
              type: 'button', className: 'cr-question-send-menu-toggle', 'aria-label': '选择发送方式',
              'aria-expanded': sendMenuOpen, title: '选择发送方式',
              onClick: () => { setModelOpen(false); setSendMenuOpen(!sendMenuOpen) },
            }, '⌄'),
            canSteer && sendMenuOpen && h('div', { className: 'cr-question-flyout cr-question-modes', role: 'group', 'aria-label': '正在回复时发送' },
              (['steer', 'ask'] as const).map((action) => h('button', {
                key: action, type: 'button', disabled: !canSend, onClick: () => void submit(action),
              }, h('span', null, action === 'steer' ? '引导' : '排队续接'),
                h('small', null, action === submitAction ? 'Enter' : primaryModifierLabel() + '+Enter'))),
            ),
          ),
        ),
      ),
    ),
  )
}

export const REVIEW_QUESTION_CSS = `
.cr-review-discussion-drawer {
  --cr-discussion-width: min(92vw, clamp(19rem, 32vw, 28rem));
  position: relative;
  z-index: 2;
  display: flex;
  flex: 0 0 auto;
  justify-content: flex-end;
  inline-size: 0;
  min-block-size: 0;
  overflow: hidden;
  pointer-events: none;
}
.cr-review-discussion-drawer[data-discussion-open="true"] {
  inline-size: var(--cr-discussion-width);
  pointer-events: auto;
}
.cr-review-question-pane {
  position: relative;
  display: flex;
  flex: 0 0 var(--cr-discussion-width);
  flex-direction: column;
  min-inline-size: 0;
  min-block-size: 0;
  padding-block-end: 10px;
  background: var(--cr-surface-elevated);
  border-inline-start: 1px solid var(--cr-border);
  color: var(--cr-text);
  opacity: 0;
  translate: 12px 0;
}
.cr-review-discussion-drawer[data-discussion-open="true"] .cr-review-question-pane {
  opacity: 1;
  translate: 0 0;
}

.cr-question-header {
  display: flex;
  align-items: center;
  min-inline-size: 0;
  gap: 10px;
  padding: 10px 12px;
  border-block-end: 1px solid var(--cr-border);
}

.cr-question-title { flex: none; font-weight: 650; }
.cr-question-reference {
  flex: 1;
  overflow: hidden;
  min-inline-size: 0;
  padding: 0;
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--cr-text-secondary);
  font: 11px var(--cr-font-mono);
  text-overflow: ellipsis;
  text-align: start;
  white-space: nowrap;
}
button.cr-question-reference { cursor: pointer; }
button.cr-question-reference:hover { text-decoration: underline; }

.cr-question-close, .cr-question-note-toggle {
  appearance: none;
  border: 0;
  border-radius: var(--cr-radius-sm, 6px);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  transition: background var(--cr-dur-fast, 140ms) var(--cr-ease, ease), transform var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-question-close {
  display: grid;
  inline-size: 24px;
  block-size: 24px;
  flex: none;
  place-items: center;
  padding: 0;
  font-size: 19px;
  line-height: 1;
}
.cr-question-close:hover, .cr-question-note-toggle:hover {
  background: var(--cr-surface-hover);
}
.cr-question-close:active { transform: scale(0.94); }

.cr-question-note {
  flex: none;
  margin: 8px 12px 0;
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-md, 10px);
}
.cr-question-note-toggle {
  display: flex;
  align-items: center;
  inline-size: 100%;
  min-inline-size: 0;
  padding: 5px 9px;
  gap: 8px;
  font-size: 12px;
  text-align: start;
}
.cr-question-note-toggle > span:first-child { flex: none; font-weight: 600; }
.cr-question-note-preview {
  flex: 1;
  min-inline-size: 0;
  color: var(--cr-text-secondary);
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.cr-question-note-chevron {
  inline-size: 6px;
  block-size: 6px;
  border-inline-end: 1px solid currentColor;
  border-block-end: 1px solid currentColor;
  rotate: 45deg;
  margin: -3px 3px 0 auto;
}
.cr-question-note[data-note-open=true] .cr-question-note-chevron { rotate: 225deg; margin-block-start: 3px; }
.cr-question-note-drawer {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
}
.cr-question-note[data-note-open=true] .cr-question-note-drawer { grid-template-rows: 1fr; opacity: 1; }
.cr-question-note-drawer-body { min-block-size: 0; overflow: hidden; }
.cr-question-note-input {
  display: block;
  inline-size: calc(100% - 16px);
  margin: 3px 8px 8px;
  padding: 6px 7px;
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-sm, 6px);
  background: transparent;
  color: inherit;
  font: inherit;
  resize: none;
}
.cr-question-note-drawer-body .cr-question-error { margin: 0 8px 6px; }

.cr-question-transcript {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-block-size: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 14px 12px;
  gap: 13px;
  user-select: text;
}
.cr-question-turn { display: flex; flex: none; flex-direction: column; gap: 10px; }
.cr-question-user,
.cr-question-answer {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.cr-question-user {
  align-self: end;
  max-inline-size: 92%;
  padding: 7px 10px;
  border-radius: var(--cr-radius-md, 10px) var(--cr-radius-md, 10px) 4px var(--cr-radius-md, 10px);
  background: var(--cr-surface-subtle);
}
.cr-question-answer { align-self: stretch; line-height: 1.6; }
.cr-question-typing { color: var(--cr-text-secondary); }
.cr-question-guidance > small { display: block; margin-bottom: 2px; color: var(--cr-text-secondary); }
.cr-question-queue-status {
  display: flex;
  gap: 7px;
  align-self: flex-end;
  align-items: center;
  color: var(--cr-text-secondary);
  font-size: 11px;
}
.cr-question-error {
  margin: 0;
  color: var(--cr-danger-fg);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.cr-question-selection-menu {
  position: absolute;
  z-index: 3;
  padding: 5px 9px;
  border: 1px solid var(--cr-border-strong);
  border-radius: var(--cr-radius-sm, 6px);
  background: var(--cr-surface-elevated);
  box-shadow: var(--cr-shadow-md, 0 6px 20px rgba(15, 23, 42, 0.16));
  color: inherit;
  font: inherit;
  cursor: pointer;
  animation: cr-pop-in var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}

.cr-question-composer {
  flex: none;
  margin: 0 12px;
  padding: 8px 9px 6px;
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-lg, 14px);
  box-shadow: 0 1px 2px rgba(0,0,0,.06);
  transition: border-color var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-question-composer:focus-within { border-color: var(--cr-accent); }
.cr-question-prompt {
  display: block;
  inline-size: 100%;
  padding: 0 2px;
  resize: none;
  border: 0;
  outline: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: 1.5;
}
.cr-question-composer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-block-start: 4px;
}
.cr-question-picker { position: relative; min-width: 0; }
.cr-question-send-picker, .cr-question-send-actions { display: flex; align-items: center; gap: 4px; }
.cr-question-send-actions { flex: none; }
.cr-question-select-trigger, .cr-question-edit-send, .cr-question-send-menu-toggle {
  max-width: 100%;
  overflow: hidden;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--cr-radius-sm, 6px);
  background: transparent;
  color: var(--cr-text-secondary);
  cursor: pointer;
  font: 550 11px var(--cr-font-sans);
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: background var(--cr-dur-fast, 140ms) var(--cr-ease, ease), color var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-question-edit-send { color: var(--cr-accent); }
.cr-question-edit-send:disabled { color: var(--cr-text-muted); cursor: default; }
.cr-question-select-trigger:hover, .cr-question-edit-send:not(:disabled):hover, .cr-question-send-menu-toggle:hover {
  background: var(--cr-surface-hover);
}
.cr-question-send-menu-toggle { padding-inline: 4px; }
.cr-question-flyout {
  position: absolute;
  z-index: 2;
  inset-block-end: calc(100% + 6px);
  inset-inline-start: 0;
  display: grid;
  gap: 6px;
  inline-size: min(230px, calc(var(--cr-discussion-width) - 34px));
  padding: 8px;
  border: 1px solid var(--cr-border-strong);
  border-radius: var(--cr-radius-md, 10px);
  background: var(--cr-surface-elevated);
  box-shadow: var(--cr-shadow-md, 0 6px 20px rgba(15, 23, 42, 0.16));
  animation: cr-pop-in var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-question-flyout label { display: grid; min-width: 0; gap: 2px; font-size: var(--cr-fs-xs, 11px); }
.cr-question-flyout select { inline-size: 100%; min-width: 0; }
.cr-question-modes { inset-inline: auto 0; inline-size: 160px; }
.cr-question-modes button {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  padding: 5px 6px;
  border: 0;
  border-radius: var(--cr-radius-sm, 6px);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  transition: background var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-question-modes button:hover { background: var(--cr-surface-hover); }
.cr-question-modes small { color: var(--cr-text-secondary); }
.cr-question-send {
  display: grid;
  inline-size: 28px;
  block-size: 28px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: var(--cr-radius-pill, 999px);
  background: var(--cr-accent);
  color: var(--cr-primary-ink, #ffffff);
  font: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  transition: background var(--cr-dur-fast, 140ms) var(--cr-ease, ease), transform var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-question-send:hover:not(:disabled) { background: var(--cr-accent-hover); }
.cr-question-send:active:not(:disabled) { transform: scale(0.94); }
.cr-question-send:disabled { background: var(--cr-surface-subtle); color: var(--cr-text-secondary); cursor: default; }
.cr-question-send.is-stopping { background: var(--cr-text); color: var(--cr-surface-elevated); }
.cr-question-send.is-stopping > span { inline-size: 8px; block-size: 8px; border-radius: 2px; background: currentColor; }
.cr-review-question-pane :is(button, .cr-question-transcript, .cr-question-note-input):focus-visible {
  outline: 2px solid var(--cr-accent);
  outline-offset: 1px;
}

[data-cr-session-view] .cr-review-question-pane { padding-block-end: 42px; }

@media (max-width: 760px) {
  .cr-review-discussion-drawer {
    position: absolute;
    inset-block: 0;
    inset-inline-end: 0;
  }
  .cr-review-discussion-drawer[data-discussion-open="true"] {
    box-shadow: -4px 0 18px rgba(0,0,0,.15);
  }
}

@media (prefers-reduced-motion: no-preference) {
  .cr-review-discussion-drawer { transition: inline-size var(--cr-dur-base, 200ms) var(--cr-ease, cubic-bezier(.2,.8,.2,1)); }
  .cr-review-question-pane { transition: opacity var(--cr-dur-fast, 140ms) var(--cr-ease, ease), translate var(--cr-dur-base, 200ms) var(--cr-ease, cubic-bezier(.2,.8,.2,1)); }
  .cr-question-note-drawer { transition: grid-template-rows var(--cr-dur-fast, 140ms) var(--cr-ease, ease), opacity var(--cr-dur-fast, 140ms) var(--cr-ease, ease); }
  .cr-question-note-chevron { transition: rotate var(--cr-dur-fast, 140ms) var(--cr-ease, ease); }
}
@media (prefers-reduced-motion: reduce) {
  .cr-question-flyout, .cr-question-selection-menu { animation: none; }
}
`
