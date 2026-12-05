import type { StateDatabase } from '../storage/db.ts'
import type { ModelRoute } from '../roles/model-policy.ts'
import {
  isWellFormedReviewText,
  mapReviewTextRange,
  normalizeReviewText,
  replaceReviewText,
  reviewTextLine,
  type ReviewTextRange,
} from './annotation-range.ts'
import { annotationReference, HunkReviewService, nextAnnotationColor, type ReviewAnnotation } from './hunk-review.ts'
import { ProposalService, type ProjectBinding, type ReviewFileView, type ReviewView } from './service.ts'

const REQUEST_TIMEOUT_MS = 10 * 60 * 1_000

export type ReviewAnnotationModel = (
  binding: ProjectBinding,
  sessionId: string,
  prompt: string,
  signal: AbortSignal,
  model?: ModelRoute,
) => Promise<string>

interface DiscussionEdit {
  readonly instruction: string
  readonly model?: ModelRoute
  readonly messages: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[]
}

type QueueRequest = {
  readonly annotationId?: string
  readonly proposalId: string
  readonly revision: number
  readonly digest: string
  readonly sessionId: string
  readonly discussion?: DiscussionEdit
}

type QueueResult =
  | { readonly ok: true; readonly queued: number }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly message: string }

function findLegacyRange(annotation: ReviewAnnotation, file: ReviewFileView, text: string): ReviewTextRange | null {
  if (!annotation.quote?.trim()) return null
  const quote = normalizeReviewText(annotation.quote)
  let at = text.indexOf(quote)
  while (at !== -1) {
    if (annotation.lineNumber === reviewTextLine(text, at)) {
      return { startOffset: at, endOffset: at + quote.length }
    }
    at = text.indexOf(quote, at + 1)
  }
  if (annotation.lineNumber !== null && file.hunks.length > 0) return null
  at = text.indexOf(quote)
  return at >= 0 && text.indexOf(quote, at + 1) === -1
    ? { startOffset: at, endOffset: at + quote.length }
    : null
}

function selectionRange(annotation: ReviewAnnotation, file: ReviewFileView): ReviewTextRange | null {
  if (annotation.unmatched) return null
  const text = normalizeReviewText((annotation.lineSide === 'old' ? file.beforeText : file.afterText) ?? '')
  if (annotation.startOffset !== null && annotation.endOffset !== null) {
    return text.slice(annotation.startOffset, annotation.endOffset) === annotation.quote
      ? { startOffset: annotation.startOffset, endOffset: annotation.endOffset }
      : null
  }
  return findLegacyRange(annotation, file, text)
}

function correspondingDraftRange(
  file: ReviewFileView,
  editable: string,
  selected: ReviewTextRange,
  note: ReviewAnnotation,
): ReviewTextRange {
  if (note.lineSide !== 'old') return selected
  const mapped = mapReviewTextRange(normalizeReviewText(file.beforeText ?? ''), editable, selected)
  const candidate = editable.slice(mapped.startOffset, mapped.endOffset)
  const excerpt = note.quote
  const at = excerpt ? candidate.indexOf(excerpt) : -1
  if (excerpt && at >= 0 && candidate.indexOf(excerpt, at + 1) === -1) {
    const startOffset = mapped.startOffset + at
    return { startOffset, endOffset: startOffset + excerpt.length }
  }
  return mapped
}

function parseReplacement(output: string): string {
  const trimmed = output.trim()
  const fenced = /^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i.exec(trimmed)
  let decoded: unknown
  try {
    decoded = JSON.parse(fenced?.[1] ?? trimmed)
  } catch {
    throw new Error('Spec 回复缺少可应用的文字替换，请重试。')
  }
  const replacement = decoded && typeof decoded === 'object' && 'replacement' in decoded
    ? decoded.replacement
    : null
  if (typeof replacement !== 'string' || replacement.length > 64_000 || !isWellFormedReviewText(replacement)) {
    throw new Error('Spec 回复的文字替换格式无效，请重试。')
  }
  return normalizeReviewText(replacement)
}

function discussionComment(previous: string, instruction: string): string {
  const text = instruction.trim()
  return previous === text || previous.endsWith(`\n\n${text}`) ? previous : [previous, text].filter(Boolean).join('\n\n')
}

export class ReviewAnnotationQueue {
  private readonly getStorage: () => StateDatabase
  private readonly makeReplacement: ReviewAnnotationModel
  private readonly active = new Map<string, AbortController>()
  private readonly discussionEdits = new Map<string, DiscussionEdit>()
  private recovered = false
  private disposed = false

  constructor(
    getStorage: () => StateDatabase,
    makeReplacement: ReviewAnnotationModel,
  ) {
    this.getStorage = getStorage
    this.makeReplacement = makeReplacement
  }

  recoverInterrupted(): void {
    if (this.recovered) return
    this.getStorage().stmt(
      `UPDATE review_inline_anchors
       SET phase = NULL, error = '上次批注处理已中断，可以重新发送。' WHERE phase IS NOT NULL`,
    ).run()
    this.recovered = true
  }

  dispose(): void {
    this.disposed = true
    for (const controller of this.active.values()) controller.abort()
    this.discussionEdits.clear()
  }

  enqueue(binding: ProjectBinding, input: QueueRequest): QueueResult {
    this.recoverInterrupted()
    const storage = this.getStorage()
    const proposals = new ProposalService(storage)
    const annotations = new HunkReviewService(storage)
    const current = proposals.getReview({ ...binding, proposalId: input.proposalId })
    if (!current) {
      return { ok: false, status: 404, code: 'not_found', message: '找不到该提案。' }
    }
    if (current.revision !== input.revision || current.reviewDigest !== input.digest ||
      (current.state !== 'draft' && current.state !== 'pending_review')) {
      return { ok: false, status: 409, code: 'stale_review', message: '请在待审阅的最新提案中处理批注。' }
    }
    const notes = annotations.listAnnotations(binding, input.proposalId, input.revision).filter((note) =>
      (!input.annotationId || input.annotationId === note.annotationId) &&
      note.status === 'open' && (input.discussion || (note.kind !== 'mark' && !!note.comment.trim())),
    )
    if (!notes.length) {
      return { ok: false, status: 409, code: 'no_pending_annotations', message: '请先为待处理的区域填写批注。' }
    }
    if (input.discussion && (!input.annotationId || !input.discussion.instruction.trim() ||
      notes.some((note) => discussionComment(note.comment, input.discussion!.instruction).length > 16_000))) {
      return { ok: false, status: 400, code: 'invalid_discussion_instruction', message: '修改要求或现有批注合计超过 16,000 字符。' }
    }
    let queued = 0
    storage.inTransaction(() => {
      for (const note of notes) {
        const file = current.files.find((item) => item.path === note.filePath)
        const range = file ? selectionRange(note, file) : null
        if (!file || !range) continue
        if (note.startOffset === null) {
          const sourceSide = note.lineSide === 'old' ? 'old' : 'new'
          const source = normalizeReviewText((sourceSide === 'old' ? file.beforeText : file.afterText) ?? '')
          storage.stmt(
            'UPDATE review_annotations SET line_side = ?, line_number = ?, quote = ? WHERE annotation_id = ?',
          ).run(
            sourceSide,
            reviewTextLine(source, range.startOffset),
            source.slice(range.startOffset, range.endOffset),
            note.annotationId,
          )
          const colorIndex = nextAnnotationColor(storage, current.projectId, current.worktreeId, current.proposalId)
          storage.stmt(
            `INSERT INTO review_inline_anchors (annotation_id, kind, color_index, start_offset, end_offset, end_line_number)
             VALUES (?, 'note', ?, ?, ?, ?)`,
          ).run(note.annotationId, colorIndex, range.startOffset, range.endOffset, reviewTextLine(source, range.endOffset - 1))
        }
        const scheduled = Number(storage.stmt(
          `UPDATE review_inline_anchors SET phase = 'queued', error = NULL
           WHERE annotation_id = ? AND phase IS NULL`,
        ).run(note.annotationId).changes)
        if (scheduled && input.discussion) {
          storage.stmt('UPDATE review_annotations SET comment = ?, updated_at = ? WHERE annotation_id = ?').run(
            discussionComment(note.comment, input.discussion.instruction), new Date().toISOString(), note.annotationId,
          )
        }
        queued += scheduled
      }
    })
    if (queued === 0) {
      return { ok: false, status: 409, code: 'no_anchored_annotations', message: '批注区域已变化，请重新选择文字。' }
    }
    if (input.annotationId && input.discussion) this.discussionEdits.set(input.annotationId, input.discussion)
    const proposalKey = JSON.stringify([current.projectId, current.worktreeId, current.proposalId])
    if (!this.active.has(proposalKey)) {
      const controller = new AbortController()
      this.active.set(proposalKey, controller)
      void this.drain(binding, input, controller, proposalKey).catch(() => undefined)
    }
    return { ok: true, queued }
  }

  private async drain(
    binding: ProjectBinding,
    input: QueueRequest,
    controller: AbortController,
    proposalKey: string,
  ): Promise<void> {
    const storage = this.getStorage()
    const proposals = new ProposalService(storage)
    const annotations = new HunkReviewService(storage)
    try {
      while (!this.disposed) {
        const current = proposals.getReview({ ...binding, proposalId: input.proposalId })
        if (!current) break
        const note = annotations.listAnnotations(binding, input.proposalId, current.revision)
          .find((item) => item.status === 'queued')
        if (!note) break
        try {
          storage.stmt(
            "UPDATE review_inline_anchors SET phase = 'processing' WHERE annotation_id = ? AND phase = 'queued'",
          ).run(note.annotationId)
          await this.process(binding, input.sessionId, current, note, controller.signal)
        } catch (error) {
          storage.stmt(
            'UPDATE review_inline_anchors SET phase = NULL, error = ? WHERE annotation_id = ? AND phase IS NOT NULL',
          ).run(
            controller.signal.aborted
              ? '批注处理已中断，可以重新发送。'
              : error instanceof Error ? error.message.slice(0, 600) : '无法处理批注。',
            note.annotationId,
          )
        } finally {
          this.discussionEdits.delete(note.annotationId)
        }
      }
    } finally {
      this.active.delete(proposalKey)
    }
  }

  private async process(
    binding: ProjectBinding,
    sessionId: string,
    review: ReviewView,
    note: ReviewAnnotation,
    signal: AbortSignal,
  ): Promise<void> {
    if (review.state !== 'draft' && review.state !== 'pending_review') {
      throw new Error('提案已结束审阅，请打开当前提案。')
    }
    const file = review.files.find((item) => item.path === note.filePath)
    const selected = file ? selectionRange(note, file) : null
    if (!file || !selected) throw new Error('原标记区域已变化，请重新选择文字。')

    const raw = file.afterText ?? ''
    const source = normalizeReviewText(raw)
    const range = correspondingDraftRange(file, source, selected, note)
    const original = source.slice(range.startOffset, range.endOffset)
    if (original.length > 32_000) throw new Error('建议重新选取更小的批注区域。')
    const discussion = this.discussionEdits.get(note.annotationId)
    const prompt = JSON.stringify({
      reference: annotationReference(note),
      side: note.lineSide,
      instruction: note.comment,
      editableText: original,
      ...(discussion?.messages.length ? { discussionContext: discussion.messages } : {}),
      ...(note.lineSide === 'old' ? { selectedOriginal: note.quote } : {}),
      ...(original === '' ? {
        insertion: {
          atStartOfLine: range.startOffset === 0 || source[range.startOffset - 1] === '\n',
          followedByText: range.endOffset < source.length && source[range.endOffset] !== '\n',
        },
      } : {}),
    })

    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    const output = await this.makeReplacement(binding, sessionId, prompt, requestSignal, discussion?.model)
    requestSignal.throwIfAborted()
    const replacement = parseReplacement(output)
    if (replacement === original) throw new Error('Spec 没有改动该段文字。可以调整批注后重试。')

    const updated = replaceReviewText(raw, range, replacement)
    const storage = this.getStorage()
    const proposals = new ProposalService(storage)
    storage.inTransaction(() => {
      const latest = proposals.getReview({ ...binding, proposalId: review.proposalId })
      if (latest?.reviewDigest !== review.reviewDigest) {
        throw new Error('处理期间提案已有新修订。请在最新修订上重新发送该批注。')
      }
      const result = proposals.reviseProposal({
        ...binding,
        proposalId: review.proposalId,
        rationale: review.rationale,
        evidenceVersion: review.evidenceVersion,
        requestReviewNow: true,
        changes: review.files.map((item) => ({ path: item.path, afterText: item.path === file.path ? updated : item.afterText })),
        annotationEdit: {
          ...range,
          annotationId: note.annotationId,
          filePath: file.path,
          previousRevision: review.revision,
          text: replacement,
        },
      })
      if (!result.ok) throw new Error(result.message)
    })
  }
}
