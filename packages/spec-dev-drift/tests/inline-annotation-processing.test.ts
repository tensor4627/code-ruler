import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { ReviewAnnotationQueue } from '../src/proposals/annotation-processing.ts'
import { getReviewAnnotationEdit } from '../src/proposals/annotation-revisions.ts'
import { annotationReference, HunkReviewService } from '../src/proposals/hunk-review.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'

test('bulk annotation processing keeps text scoped, migrates stable anchors and advances after failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coderuler-inline-'))
  const projectRoot = join(dir, 'project')
  mkdirSync(projectRoot)
  const filename = join(projectRoot, 'SPEC.md')
  writeFileSync(filename, 'Base spec.\r\n')
  const db = new StateDatabase(join(dir, 'state'))
  const proposals = new ProposalService(db)
  const review = new HunkReviewService(db)
  const binding = { projectRoot, worktreeRoot: projectRoot }
  const calls: {
    readonly instruction: string
    readonly editableText: string
    readonly reference: string
    readonly finish: (response: string) => void
  }[] = []
  const queue = new ReviewAnnotationQueue(() => db, async (_, sessionId, prompt) => {
    assert.equal(sessionId, 'review-chat')
    assert.equal(prompt.includes(projectRoot), false)
    const content = JSON.parse(prompt)
    return new Promise((finish) => calls.push({ ...content, finish }))
  })
  try {
    const proposed = proposals.createProposal({
      ...binding,
      proposalId: 'inline',
      title: 'Spec review',
      rationale: 'Current draft',
      evidenceVersion: 'evidence',
      changes: [{ path: 'SPEC.md', afterText: 'Red then blue.\r\nKeep this.\r\n' }],
    })
    assert.equal(proposed.ok, true)
    const first = proposed.review
    const token = proposals.getReviewChangeToken(binding)
    const make = (quote: string, comment: string, startOffset: number, kind: 'note' | 'mark' = 'note') =>
      review.addAnnotation(binding, {
        proposalId: first.proposalId,
        revision: first.revision,
        filePath: 'SPEC.md',
        lineSide: 'new',
        quote,
        startOffset,
        endOffset: startOffset + quote.length,
        kind,
        comment,
      })
    const red = make('Red', 'Change the first colour.', 0)
    const blue = make('blue', 'Expand the second colour.', 9)
    const mark = make('Keep', '', 15, 'mark')
    const question = review.addAnnotation(binding, {
      proposalId: first.proposalId,
      revision: first.revision,
      filePath: 'SPEC.md',
      lineSide: 'new',
      startOffset: 15,
      endOffset: 25,
      focusStartOffset: 20,
      focusEndOffset: 24,
      kind: 'question',
      comment: '',
    })
    assert.deepEqual([red.colorIndex, blue.colorIndex, mark.colorIndex, question.colorIndex], [0, 1, 2, 3])
    assert.equal(question.quote, 'Keep this.')
    assert.equal(question.focusQuote, 'this')
    assert.notEqual(proposals.getReviewChangeToken(binding), token)
    assert.throws(() => make('wrong', '', 15, 'mark'), /选中文字和当前提案不一致/)

    const request = { proposalId: first.proposalId, revision: first.revision, digest: first.reviewDigest, sessionId: 'review-chat' }
    assert.deepEqual(queue.enqueue(binding, request), { ok: true, queued: 2 })
    const statuses = () => review.listAnnotations(binding, first.proposalId, 1).map((annotation) => annotation.status)
    assert.deepEqual(statuses(), ['processing', 'queued', 'open', 'open'])
    assert.equal(calls[0].reference, 'coderuler://inline@1/SPEC.md#L1')
    assert.equal(calls[0].editableText, 'Red')
    assert.equal(review.updateAnnotation(red.annotationId, 'Changed while processing'), null)
    calls[0].finish('unexpected model output')
    await setImmediate()
    assert.equal(calls[1].editableText, 'blue')
    assert.deepEqual(statuses(), ['open', 'processing', 'open', 'open'])
    calls[1].finish(JSON.stringify({ replacement: 'a vivid\nblue' }))
    await setImmediate()

    const latest = proposals.getReview({ ...binding, proposalId: first.proposalId })!
    assert.equal(latest.revision, 2)
    assert.equal(latest.files[0].afterText, 'Red then a vivid\r\nblue.\r\nKeep this.\r\n')
    assert.equal(readFileSync(filename, 'utf8'), 'Base spec.\r\n')
    const remaining = review.listAnnotations(binding, first.proposalId, latest.revision)
    assert.deepEqual(remaining.map((annotation) => annotation.annotationId), [red.annotationId, mark.annotationId, question.annotationId])
    assert.match(remaining[0].error ?? '', /缺少可应用/)
    assert.deepEqual([remaining[1].lineNumber, remaining[1].startOffset, remaining[1].colorIndex], [3, 23, 2])
    assert.deepEqual([remaining[2].focusLineNumber, remaining[2].focusStartOffset, remaining[2].focusQuote], [3, 28, 'this'])
    assert.equal(annotationReference(remaining[2], { focus: true }), 'coderuler://inline@2/SPEC.md#L3')
    assert.equal(review.getAnnotation(binding, blue.annotationId)?.status, 'resolved')
    assert.deepEqual({ ...getReviewAnnotationEdit(db, latest.revisionId) }, {
      annotationId: blue.annotationId,
      filePath: 'SPEC.md',
      previousRevision: 1,
      startOffset: 9,
      endOffset: 13,
      text: 'a vivid\nblue',
    })
  } finally {
    queue.dispose()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an external revision supersedes stale model output and later notes use their new location', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coderuler-inline-external-'))
  const projectRoot = join(dir, 'project')
  mkdirSync(projectRoot)
  const db = new StateDatabase(join(dir, 'state'))
  const binding = { projectRoot, worktreeRoot: projectRoot }
  const proposals = new ProposalService(db)
  const review = new HunkReviewService(db)
  const jobs: { readonly range: string; readonly finish: (response: string) => void }[] = []
  const queue = new ReviewAnnotationQueue(() => db, async (_, __, prompt) =>
    new Promise((finish) => jobs.push({ range: JSON.parse(prompt).editableText, finish })),
  )
  const write = {
    ...binding,
    proposalId: 'inline-external',
    title: 'Spec',
    rationale: 'Initial',
    evidenceVersion: 'v1',
    changes: [{ path: 'SPEC.md', afterText: 'First\nSecond\n' }],
  }
  try {
    const proposed = proposals.createProposal(write)
    assert.equal(proposed.ok, true)
    const current = proposed.review
    for (const [quote, startOffset] of [['First', 0], ['Second', 6]] as const) {
      review.addAnnotation(binding, {
        proposalId: current.proposalId,
        revision: current.revision,
        filePath: 'SPEC.md',
        lineSide: 'new',
        quote,
        startOffset,
        endOffset: startOffset + quote.length,
        kind: 'note',
        comment: 'Clarify this text',
      })
    }
    assert.equal(queue.enqueue(binding, {
      proposalId: current.proposalId, revision: current.revision, digest: current.reviewDigest, sessionId: 'review-chat',
    }).ok, true)
    const independent = proposals.reviseProposal({
      ...write,
      changes: [{ path: 'SPEC.md', afterText: 'Intro\nFirst\nSecond\n' }],
    })
    assert.equal(independent.ok, true)
    jobs[0].finish(JSON.stringify({ replacement: 'stale' }))
    await setImmediate()
    assert.deepEqual(jobs.map((job) => job.range), ['First', 'Second'])
    jobs[1].finish(JSON.stringify({ replacement: 'Clarified second' }))
    await setImmediate()
    const latest = proposals.getReview({ ...binding, proposalId: current.proposalId })!
    assert.equal(latest.files[0].afterText, 'Intro\nFirst\nClarified second\n')
    const [remaining] = review.listAnnotations(binding, current.proposalId, latest.revision)
    assert.equal(remaining.quote, 'First')
    assert.equal(remaining.lineNumber, 2)
    assert.match(remaining.error ?? '', /已有新修订/)
  } finally {
    queue.dispose()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
