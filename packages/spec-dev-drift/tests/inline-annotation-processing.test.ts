import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import type { DshToolDefinition } from '../src/host/dsh-types.ts'
import { ReviewDiscussionStore } from '../src/host/review-discussion-store.ts'
import { registerSddTools } from '../src/host/tools.ts'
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

for (const storedUnmatched of [false, true]) {
  test(storedUnmatched
    ? 'reopening a database retires previously unmatched annotations and frees their marker numbers'
    : 'a changed selection retires its discussion and frees its marker number for valid annotations', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'coderuler-unmatched-annotation-'))
    const projectRoot = join(dir, 'project')
    const stateDir = join(dir, 'state')
    mkdirSync(projectRoot)
    let db = new StateDatabase(stateDir)
    t.after(() => {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    })

    const binding = { projectRoot, worktreeRoot: projectRoot }
    const proposalId = 'unmatched-annotation'
    const sessionId = 'review-chat'
    const initialText = 'Obsolete paragraph.\nKeep this line.\nLegacy text.\n'
    const currentText = 'New introduction.\nNew section.\nKeep this line.\nLegacy text.\n'
    const draft = { ...binding, proposalId, title: 'Spec', rationale: 'Review notes', evidenceVersion: 'v1' }
    const proposals = new ProposalService(db)
    assert.ok(proposals.createProposal({ ...draft, changes: [{ path: 'SPEC.md', afterText: initialText }] }).ok)
    const initialReview = new HunkReviewService(db)
    const add = (kind: 'note' | 'question', quote: string, comment: string) => initialReview.addAnnotation(binding, {
      proposalId, revision: 1, filePath: 'SPEC.md', lineSide: 'new', kind, comment,
      startOffset: initialText.indexOf(quote), endOffset: initialText.indexOf(quote) + quote.length,
    })
    const stale = add('question', 'Obsolete paragraph.', 'Clarify the old paragraph.')
    const valid = add('note', 'Keep this line.', 'Clarify the retained paragraph.')
    const addDiscussion = () => {
      const store = new ReviewDiscussionStore(db)
      assert.ok(store.append(stale.annotationId, {
        sessionId, action: 'ask', question: 'What does the old paragraph mean?', model: { provider: 'test', model: 'fixture' },
      }))
      const turn = store.startNext(stale.annotationId)
      assert.ok(turn)
      assert.ok(store.writeAnswer(turn, 'The answer refers only to that paragraph.', 'complete'))
    }
    addDiscussion()

    const revised = proposals.reviseProposal({ ...draft, changes: [{ path: 'SPEC.md', afterText: currentText }] })
    assert.ok(revised.ok)
    const { revision, reviewDigest } = revised.review
    if (storedUnmatched) {
      // Reconstruct the previous implementation's persisted unmatched row on the latest revision.
      db.stmt("UPDATE review_annotations SET status = 'open', revision = ?, hunk_index = NULL WHERE annotation_id = ?")
        .run(revision, stale.annotationId)
      db.stmt("UPDATE review_inline_anchors SET unmatched = 1, phase = NULL, error = 'Old selection missing' WHERE annotation_id = ?")
        .run(stale.annotationId)
      if (new ReviewDiscussionStore(db).read(stale.annotationId).length === 0) addDiscussion()
      db.close()
      db = new StateDatabase(stateDir)
    }

    const review = new HunkReviewService(db)
    assert.equal(review.getAnnotation(binding, stale.annotationId)?.status, 'resolved')
    assert.equal(review.getAnnotation(binding, stale.annotationId)?.comment, stale.comment)
    assert.deepEqual(new ReviewDiscussionStore(db).read(stale.annotationId), [])
    assert.equal(review.getAnnotation(binding, valid.annotationId)?.lineNumber, 3)
    assert.equal(review.listWorkspaceProposals(binding)[0].openAnnotationCount, 1)
    const legacy = review.addAnnotation(binding, {
      proposalId, revision, filePath: 'SPEC.md', hunkIndex: 0, lineSide: 'new', lineNumber: 4,
      quote: 'Legacy text.', comment: 'Clarify the legacy note.',
    })
    assert.equal(legacy.startOffset, null)

    const tools = new Map<string, DshToolDefinition>()
    t.after(registerSddTools({
      commands: { register: () => () => {} },
      tools: {
        register(definition) {
          tools.set(definition.name, definition)
          return () => tools.delete(definition.name)
        },
        guard: () => () => {},
      },
    }, () => db))
    const markerTool = tools.get('sdd_review_markers')
    assert.ok(markerTool)
    const markerArgs = { proposalId, numbers: [1, 2, 3] }
    const markers = await markerTool.execute(markerArgs, {
      callId: 'resolve-markers', name: markerTool.name, arguments: markerArgs,
      agent: { session: { id: sessionId, header: { cwd: projectRoot } } }, signal: new AbortController().signal,
    })
    assert.deepEqual(markers, {
      proposalId, revision,
      markers: [
        { number: 1, reference: `coderuler://${proposalId}@${revision}/SPEC.md#L3`, quote: 'Keep this line.' },
        { number: 2, reference: `coderuler://${proposalId}@${revision}/SPEC.md#L4`, quote: 'Legacy text.' },
      ],
    })

    const edits: string[] = []
    const queue = new ReviewAnnotationQueue(() => db, async (_, __, prompt) => {
      const text = JSON.parse(prompt).editableText
      edits.push(text)
      return JSON.stringify({ replacement: `Revised ${text}` })
    })
    t.after(() => queue.dispose())
    const request = { proposalId, revision, digest: reviewDigest, sessionId }
    assert.equal(queue.enqueue(binding, { ...request, annotationId: stale.annotationId }).ok, false)
    assert.deepEqual(queue.enqueue(binding, request), { ok: true, queued: 2 })
    await setImmediate()
    assert.deepEqual(edits, ['Keep this line.', 'Legacy text.'])
    assert.equal(review.getAnnotation(binding, valid.annotationId)?.status, 'resolved')
    assert.equal(review.getAnnotation(binding, legacy.annotationId)?.status, 'resolved')
  })
}
