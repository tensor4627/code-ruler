import type { StateDatabase } from '../storage/db.ts'
import { mapReviewTextRange, normalizeReviewText, reviewTextLine, type ReviewTextRange } from './annotation-range.ts'
import type { ReviewFileView, ReviewView } from './service.ts'

export interface ReviewAnnotationEdit extends ReviewTextRange {
  readonly annotationId: string
  readonly filePath: string
  readonly previousRevision: number
  readonly text: string
}

interface StoredAnchor {
  readonly annotation_id: string
  readonly file_path: string
  readonly line_side: 'old' | 'new'
  readonly hunk_index: number | null
  readonly start_offset: number
  readonly end_offset: number
  readonly focus_start_offset: number | null
  readonly focus_end_offset: number | null
  readonly focus_quote: string | null
  readonly quote: string
  readonly unmatched: number
}

function hunkAtLine(file: ReviewFileView, side: 'old' | 'new', first: number, last: number): number | null {
  if (file.hunks.length === 0) return 0
  const index = file.hunks.findIndex((hunk) => hunk.lines.some((line) => {
    const number = side === 'old' ? line.oldLine : line.newLine
    return number !== null && number >= first && number <= last
  }))
  return index < 0 ? null : index
}

function onlyOccurrence(text: string, quote: string): ReviewTextRange | null {
  if (!quote) return null
  const at = text.indexOf(quote)
  return at >= 0 && text.indexOf(quote, at + 1) === -1
    ? { startOffset: at, endOffset: at + quote.length }
    : null
}

export function migrateReviewAnnotations(
  storage: StateDatabase,
  previous: ReviewView,
  next: ReviewView,
  edit?: ReviewAnnotationEdit,
  approvedHunks?: ReadonlyMap<string, ReadonlySet<number>>,
): void {
  const rows = storage.stmt(
    `SELECT a.annotation_id, a.file_path, a.line_side, a.hunk_index, a.quote,
            i.start_offset, i.end_offset, i.focus_start_offset, i.focus_end_offset, i.focus_quote, i.unmatched
     FROM review_annotations a JOIN review_inline_anchors i USING (annotation_id)
     WHERE a.project_id = ? AND a.worktree_id = ? AND a.proposal_id = ?
       AND a.revision = ? AND a.status = 'open' ORDER BY a.rowid`,
  ).all(previous.projectId, previous.worktreeId, previous.proposalId, previous.revision) as unknown as StoredAnchor[]
  for (const anchor of rows) {
    if (
      edit?.annotationId === anchor.annotation_id ||
      (anchor.hunk_index !== null && approvedHunks?.get(anchor.file_path)?.has(anchor.hunk_index))
    ) {
      storage.stmt(
        "UPDATE review_annotations SET status = 'resolved', updated_at = ? WHERE annotation_id = ?",
      ).run(next.updatedAt, anchor.annotation_id)
      storage.stmt(
        'UPDATE review_inline_anchors SET phase = NULL, error = NULL WHERE annotation_id = ?',
      ).run(anchor.annotation_id)
      continue
    }

    const previousFile = previous.files.find((file) => file.path === anchor.file_path)
    const nextFile = next.files.find((file) => file.path === anchor.file_path)
    const before = anchor.line_side === 'old' ? previousFile?.beforeText : previousFile?.afterText
    const after = anchor.line_side === 'old' ? nextFile?.beforeText : nextFile?.afterText
    const affectedByEdit = edit?.filePath === anchor.file_path && anchor.line_side === 'new'
    const previousText = before == null ? null : normalizeReviewText(before)
    const nextText = after == null ? null : normalizeReviewText(after)
    let nextRange = previousText != null && nextText != null && !anchor.unmatched
      ? mapReviewTextRange(
          previousText,
          nextText,
          { startOffset: anchor.start_offset, endOffset: anchor.end_offset },
          affectedByEdit ? edit : undefined,
        )
      : null
    if (nextText != null && !affectedByEdit && (!nextRange ||
      nextText.slice(nextRange.startOffset, nextRange.endOffset) !== anchor.quote)) {
      const matched = onlyOccurrence(nextText, anchor.quote)
      const questionFocusStillVisible = nextRange && anchor.focus_quote &&
        onlyOccurrence(nextText.slice(nextRange.startOffset, nextRange.endOffset), anchor.focus_quote)
      nextRange = matched ?? (questionFocusStillVisible ? nextRange : null)
    }

    const quote = nextText != null && nextRange
      ? nextText.slice(nextRange.startOffset, nextRange.endOffset)
      : ''
    if (!quote.trim() || !nextFile || nextText == null || !nextRange) {
      storage.stmt(
        'UPDATE review_annotations SET revision = ?, hunk_index = NULL, updated_at = ? WHERE annotation_id = ?',
      ).run(next.revision, next.updatedAt, anchor.annotation_id)
      storage.stmt(
        'UPDATE review_inline_anchors SET unmatched = 1, phase = NULL, error = ? WHERE annotation_id = ?',
      ).run('原标记区域已变化，请重新选择要修改的文字。', anchor.annotation_id)
      continue
    }

    let focusRange: ReviewTextRange | null = null
    if (anchor.focus_quote && anchor.focus_start_offset !== null && anchor.focus_end_offset !== null) {
      const matches = onlyOccurrence(quote, anchor.focus_quote)
      if (matches) {
        focusRange = {
          startOffset: nextRange.startOffset + matches.startOffset,
          endOffset: nextRange.startOffset + matches.endOffset,
        }
      } else if (previousText != null && !anchor.unmatched) {
        const mappedFocus = mapReviewTextRange(
          previousText,
          nextText,
          { startOffset: anchor.focus_start_offset, endOffset: anchor.focus_end_offset },
          affectedByEdit ? edit : undefined,
        )
        if (mappedFocus.startOffset >= nextRange.startOffset && mappedFocus.endOffset <= nextRange.endOffset &&
            nextText.slice(mappedFocus.startOffset, mappedFocus.endOffset) === anchor.focus_quote) {
          focusRange = mappedFocus
        }
      }
    }

    const firstLine = reviewTextLine(nextText, nextRange.startOffset)
    const lastLine = reviewTextLine(nextText, nextRange.endOffset - 1)
    const hunkIndex = hunkAtLine(nextFile, anchor.line_side, firstLine, lastLine)
    storage.stmt(
      `UPDATE review_annotations SET revision = ?, hunk_index = ?, line_number = ?, quote = ?, updated_at = ?
       WHERE annotation_id = ?`,
    ).run(next.revision, hunkIndex, firstLine, quote, next.updatedAt, anchor.annotation_id)
    storage.stmt(
      `UPDATE review_inline_anchors SET start_offset = ?, end_offset = ?, end_line_number = ?, unmatched = 0,
         focus_start_offset = ?, focus_end_offset = ?, focus_quote = ?, focus_line_number = ?, focus_end_line_number = ?
       WHERE annotation_id = ?`,
    ).run(
      nextRange.startOffset, nextRange.endOffset, lastLine,
      focusRange?.startOffset ?? null,
      focusRange?.endOffset ?? null,
      focusRange ? anchor.focus_quote : null,
      focusRange ? reviewTextLine(nextText, focusRange.startOffset) : null,
      focusRange ? reviewTextLine(nextText, focusRange.endOffset - 1) : null,
      anchor.annotation_id,
    )
  }

  if (edit) {
    storage.stmt(
      `INSERT INTO review_annotation_edits (
        revision_id, annotation_id, file_path, previous_revision, start_offset, end_offset, text
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      next.revisionId,
      edit.annotationId,
      edit.filePath,
      edit.previousRevision,
      edit.startOffset,
      edit.endOffset,
      edit.text,
    )
  }
}

export function getReviewAnnotationEdit(storage: StateDatabase, revisionId: string): ReviewAnnotationEdit | null {
  const row = storage.stmt(
    `SELECT annotation_id AS annotationId, file_path AS filePath, previous_revision AS previousRevision,
            start_offset AS startOffset, end_offset AS endOffset, text
     FROM review_annotation_edits WHERE revision_id = ?`,
  ).get(revisionId)
  return (row as unknown as ReviewAnnotationEdit | undefined) ?? null
}
