import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { RoleSettingsService } from '../src/config/role-settings.ts'
import type { DshHttpIncomingRequest, DshPluginContext } from '../src/host/dsh-types.ts'
import { registerCodeRulerHttpApi } from '../src/host/http-api.ts'
import { readReviewDiscussionContext } from '../src/host/review-questions.ts'
import { HunkReviewService } from '../src/proposals/hunk-review.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'

const QUESTION_PATH = '/code-ruler/reviews/question'

test('review discussion is scoped and persists selection, steering, FIFO and completion lifecycle', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-review-discussion-'))
  const wt = join(root, 'wt')
  const unrelated = join(root, 'unrelated')
  mkdirSync(wt)
  mkdirSync(unrelated)
  let db = new StateDatabase(join(root, 'db'))
  const binding = { projectRoot: wt, worktreeRoot: wt }
  const draft = {
    ...binding,
    proposalId: 'SP-DISCUSSION',
    title: 'Scoped discussion',
    rationale: 'Private assumptions',
    evidenceVersion: '1',
    changes: [{ path: 'spec.md', afterText: '# Terms\nOnly approved data\nUnrelated material\n' }],
  }
  const initial = new ProposalService(db).createProposal(draft)
  assert.ok(initial.ok)
  const annotation = new HunkReviewService(db).addAnnotation(binding, {
    proposalId: draft.proposalId,
    revision: 1,
    filePath: 'spec.md',
    lineSide: 'new',
    kind: 'question',
    startOffset: 8,
    endOffset: 26,
    focusStartOffset: 13,
    focusEndOffset: 26,
    comment: 'Unsaved analysis must stay in the annotation.',
  })
  const originalRoute = {
    mode: 'explicit',
    provider: 'openai-codex',
    model: 'gpt-6.2-sol',
    reasoningEffort: 'high',
  } as const
  new RoleSettingsService(db).setProjectOverride(wt, 'spec', originalRoute)

  const requests: any[] = []
  const routes = new Map<string, (request: any, response: any) => void | Promise<void>>()
  const llm = {
    listProviders: () => [{ id: 'openai-codex', name: 'OpenAI' }],
    listModels: async () => [{ provider: 'openai-codex', id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' }],
    async *stream(options: any) {
      const call = { ...options, finish: () => {} }
      requests.push(call)
      yield { type: 'text-delta', index: 0, text: '已读取' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '已读取' } }
      await new Promise<void>((resolve) => {
        call.finish = resolve
        if (options.signal.aborted) resolve()
        else options.signal.addEventListener('abort', resolve, { once: true })
      })
      options.signal.throwIfAborted()
      yield { type: 'block-end', index: 1, block: { type: 'text', text: '选区。' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const ctx: DshPluginContext = {
    commands: { register: () => () => {} },
    agents: {
      get(id) {
        const cwd = id === 'target' ? wt : unrelated
        return {
          id,
          session: { id, header: { id, cwd } },
          model: { current: () => ({ provider: 'parent', model: 'main' }), select() {} },
        }
      },
    },
    webServer: {
      register(route) {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    },
    connection: { requestRejection: (req) => req.headers['x-auth'] === 'ok' ? undefined : 401 },
    llm,
  }
  let dispose = registerCodeRulerHttpApi(ctx, () => db)
  t.after(() => {
    dispose()
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  async function call(body?: Record<string, unknown>, sessionId = 'target', authenticated = true) {
    const handler = routes.get(QUESTION_PATH)
    assert.ok(handler)
    const params = { annotationId: annotation.annotationId, sessionId }
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify({ ...params, ...body }))] : []), {
      method: body ? 'POST' : 'GET',
      url: body ? QUESTION_PATH : `${QUESTION_PATH}?${new URLSearchParams(params)}`,
      headers: { 'content-type': 'application/json', 'x-auth': authenticated ? 'ok' : '' },
    }) as DshHttpIncomingRequest & AsyncIterable<Buffer>
    let response = ''
    const res = {
      statusCode: 200,
      setHeader() {},
      end(text?: string) { response = text ?? '' },
    }
    await handler(req, res)
    return { status: res.statusCode, body: response ? JSON.parse(response) : null }
  }

  const firstMessage = { action: 'ask', question: '具体指什么？' }
  assert.equal((await call(firstMessage, 'target', false)).status, 401)
  assert.equal((await call(firstMessage, 'another-worktree')).status, 404)
  assert.equal((await call({ ...firstMessage, model: { provider: 'unknown', model: 'unavailable' } })).status, 400)
  const first = (await call(firstMessage)).body
  assert.equal(first.running, true)
  await setImmediate()
  const active = (await call()).body
  assert.equal(active.activeTurnId, first.activeTurnId)
  assert.equal(active.messages.find((message: any) => message.role === 'assistant').text, '已读取')

  const request = requests[0]
  assert.match(request.system, /Spec 角色/)
  assert.equal(request.provider, 'openai-codex')
  assert.equal(request.model, 'gpt-6.2-sol')
  assert.equal(request.reasoningEffort, 'high')
  assert.deepEqual(request.tools, [])
  assert.deepEqual(JSON.parse(request.messages[0].content[0].text), {
    selection: { reference: 'coderuler://SP-DISCUSSION@1/spec.md#L2', text: 'approved data' },
    question: '具体指什么？',
  })

  const queued = (await call({
    action: 'ask',
    question: '为什么这个要求是必要的？',
    model: { provider: 'openai-codex', model: 'gpt-6.2-astra' },
  })).body
  assert.equal(queued.queued, 1)
  assert.equal(requests.length, 1)
  const steer = (await call({
    action: 'steer',
    question: '请重点说明适用范围。',
    turnId: first.activeTurnId,
    model: { provider: 'openai-codex', model: 'gpt-6.2-astra' },
  })).body
  await setImmediate()
  assert.equal(steer.activeTurnId, first.activeTurnId)
  assert.equal(requests.length, 2)
  assert.ok(request.signal.aborted)
  assert.equal(requests[1].model, 'gpt-6.2-astra')
  const steered = JSON.parse(requests[1].messages[0].content[0].text)
  assert.deepEqual(steered.steering, ['请重点说明适用范围。'])
  assert.equal(steered.interruptedAnswer, '已读取')

  const stopped = (await call({ action: 'cancel' })).body
  await setImmediate()
  assert.equal(stopped.running, false)
  assert.equal(stopped.paused, true)
  assert.equal(stopped.queued, 1)
  assert.equal((await call()).body.paused, true)
  assert.equal(requests.length, 2)

  db.stmt("UPDATE review_inline_anchors SET phase = 'processing' WHERE annotation_id = ?").run(annotation.annotationId)
  const resumed = (await call({ action: 'ask', question: '还有其他要求吗？' })).body
  assert.equal(resumed.queued, 2)
  assert.equal(resumed.paused, false)
  assert.equal(requests.length, 2)
  db.stmt('UPDATE review_inline_anchors SET phase = NULL WHERE annotation_id = ?').run(annotation.annotationId)
  assert.equal((await call()).body.queued, 1)
  await setImmediate()
  assert.equal(requests[2].model, 'gpt-6.2-astra')
  assert.equal(requests[2].reasoningEffort, undefined)
  requests[2].finish()
  await setImmediate()
  assert.equal(requests[3].model, 'gpt-6.2-sol')
  assert.equal(requests[3].messages[1].content[0].text, '已读取选区。')
  requests[3].finish()
  await setImmediate()
  assert.deepEqual(new RoleSettingsService(db).getEffectiveOverrides(wt, 'spec').projectUserOverride, originalRoute)
  const completed = (await call()).body
  assert.equal(completed.running, false)
  assert.equal(completed.queued, 0)
  assert.equal(completed.messages.length, 6)

  dispose()
  db.close()
  db = new StateDatabase(join(root, 'db'))
  dispose = registerCodeRulerHttpApi(ctx, () => db)
  assert.deepEqual((await call()).body, completed)
  assert.equal(readReviewDiscussionContext(db, annotation.annotationId).length, 4)
  assert.equal(requests.length, 4)

  const revised = new ProposalService(db).reviseProposal({
    ...draft,
    changes: [{ path: 'spec.md', afterText: '# Terms\nApproved data only\nUnrelated material\n' }],
    annotationEdit: {
      annotationId: annotation.annotationId,
      filePath: 'spec.md',
      previousRevision: 1,
      startOffset: 8,
      endOffset: 26,
      text: 'Approved data only',
    },
  })
  assert.ok(revised.ok)
  assert.equal((await call()).status, 404)
  assert.deepEqual(readReviewDiscussionContext(db, annotation.annotationId), [])
})
