import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { UsageAnalyticsService } from '../src/analytics/usage.ts'
import { ArchiveService, parseMarkdownOutline } from '../src/archives/service.ts'
import { CaseService } from '../src/cases/service.ts'
import type {
  DshHttpIncomingRequest,
  DshHttpServerResponse,
  DshPluginContext,
  DshToolDefinition,
} from '../src/host/dsh-types.ts'
import {
  CODE_RULER_ARCHIVES_PATH,
  CODE_RULER_ARCHIVES_PRECEDENT_PATH,
  CODE_RULER_ARCHIVES_SAVE_PATH,
  CODE_RULER_PENDING_REVIEWS_PATH,
  CODE_RULER_REVIEWS_ACTION_PATH,
  CODE_RULER_REVIEWS_ANNOTATE_PATH,
  CODE_RULER_REVIEWS_PATH,
  registerCodeRulerHttpApi,
} from '../src/host/http-api.ts'
import { registerSddTools } from '../src/host/tools.ts'
import { HunkReviewService, reconstructSelectedFileText } from '../src/proposals/hunk-review.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'

async function callRoute(
  routes: Map<string, (req: any, res: any) => any>,
  urlPath: string,
  method: 'GET' | 'POST',
  body?: unknown,
  authOk = true,
): Promise<{ readonly status: number; readonly json: any }> {
  const exactPath = urlPath.split('?')[0]
  const handler = routes.get(exactPath)
  assert.ok(handler, `Missing route ${exactPath}`)
  const str = body === undefined ? '' : JSON.stringify(body)
  const req = Object.assign(Readable.from(str ? [Buffer.from(str, 'utf8')] : []), {
    method,
    url: urlPath,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(authOk ? { 'x-auth': 'ok' } : {}),
    },
  }) as unknown as DshHttpIncomingRequest & AsyncIterable<Buffer>

  let statusCode = 200
  let out = ''
  const res: DshHttpServerResponse = {
    get statusCode() {
      return statusCode
    },
    set statusCode(c: number) {
      statusCode = c
    },
    setHeader() {},
    end(chunk?: string | Uint8Array) {
      if (chunk) out += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    },
  }
  await handler(req, res)
  return { status: statusCode, json: out ? JSON.parse(out) : null }
}

test('the annotation route binds changes to the current workspace and submits a scoped Spec revision', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-annotation-route-'))
  const db = new StateDatabase(join(root, 'db'))
  const wt = join(root, 'wt')
  mkdirSync(wt)
  const routes = new Map<string, (req: any, res: any) => any>()
  const tools = new Map<string, DshToolDefinition>()
  const requests: Array<{ readonly tools: readonly unknown[]; readonly messages: readonly { readonly content: { readonly text: string }[] }[] }> = []
  const llm = {
    listProviders: () => [],
    listModels: async () => [],
    async *stream(options: (typeof requests)[number]) {
      requests.push(options)
      yield { type: 'text-delta', text: '{"replacement":"Revised"}', index: 0 }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const ctx: DshPluginContext = {
    commands: { register: () => () => {} },
    agents: {
      get: (id) => id === 'my-session' ? {
        id,
        options: { provider: 'test-provider', model: 'test-model' },
        session: { id, header: { id, cwd: wt } },
      } : undefined,
    },
    llm,
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
      guard: () => () => {},
    },
    webServer: {
      register: (route) => {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    },
    connection: { requestRejection: (req) => (req.headers['x-auth'] === 'ok' ? undefined : 401) },
  }
  const dispose = registerCodeRulerHttpApi(ctx, () => db)
  const disposeTools = registerSddTools(ctx, () => db)
  try {
    const proposal = new ProposalService(db).createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      title: 'Focused review',
      rationale: 'Test the review route',
      evidenceVersion: '1',
      changes: [{ path: 'SPEC.md', afterText: 'Selected only.\n' }],
    })
    assert.ok(proposal.ok)
    const review = proposal.review
    const body = { sessionId: 'my-session', proposalId: review.proposalId, revision: review.revision, digest: review.reviewDigest }
    const annotate = (fields: Record<string, unknown>, authenticated = true) => callRoute(
      routes, CODE_RULER_REVIEWS_ANNOTATE_PATH, 'POST', { ...body, ...fields }, authenticated,
    )
    const added = await annotate({
      action: 'add',
      kind: 'note',
      filePath: 'SPEC.md',
      lineSide: 'new',
      startOffset: 0,
      endOffset: 8,
      comment: 'Improve the selected phrase.',
    })
    assert.equal(added.status, 200)
    const annotationId = added.json.annotation.annotationId
    const mark = await annotate({ action: 'add', kind: 'mark', filePath: 'SPEC.md', lineSide: 'new', startOffset: 9, endOffset: 13 })
    assert.equal(mark.status, 200)
    assert.equal((await annotate({ action: 'update', projectRoot: root, annotationId, comment: 'Wrong workspace' })).status, 404)
    assert.equal((await annotate({ action: 'process', annotationId }, false)).status, 401)
    assert.equal((await annotate({ action: 'process', annotationId })).json.queued, 1)
    await setImmediate()
    const active = await callRoute(routes, `${CODE_RULER_REVIEWS_PATH}?sessionId=my-session`, 'GET')
    assert.equal(active.json.activeReview.revision, 2)
    assert.equal(active.json.activeReview.files[0].afterText, 'Revised only.\n')
    assert.equal(active.json.lastAnnotationEdit.text, 'Revised')
    const markerTool = tools.get('sdd_review_markers')
    assert.ok(markerTool)
    const markerResolution = await markerTool.execute({ numbers: [1] }, {
      callId: 'resolve-mark',
      name: markerTool.name,
      arguments: { numbers: [1] },
      agent: ctx.agents?.get('my-session'),
      signal: new AbortController().signal,
    })
    assert.deepEqual(markerResolution, {
      proposalId: review.proposalId,
      revision: 2,
      markers: [{ number: 1, reference: `coderuler://${review.proposalId}@2/SPEC.md#L1`, quote: 'only' }],
    })
    assert.deepEqual(requests[0].tools, [])
    assert.deepEqual(JSON.parse(requests[0].messages[0].content[0].text), {
      reference: `coderuler://${review.proposalId}@1/SPEC.md#L1`,
      side: 'new',
      instruction: 'Improve the selected phrase.',
      editableText: 'Selected',
    })
  } finally {
    disposeTools()
    dispose()
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('discussion can send explicit and natural-language edits through the same annotation queue', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-discussion-review-edit-'))
  const db = new StateDatabase(join(root, 'db'))
  const wt = join(root, 'wt')
  mkdirSync(wt)
  const binding = { projectRoot: wt, worktreeRoot: wt }
  const routes = new Map<string, (req: any, res: any) => any>()
  const editRequests: Array<{ model: string; prompt: Record<string, unknown> }> = []
  const sessionId = 'discussion-session'
  const ctx: DshPluginContext = {
    commands: { register: () => () => {} },
    agents: {
      get: (id) => id === sessionId ? {
        id, options: { provider: 'test', model: 'configured' }, session: { id, header: { id, cwd: wt } },
      } : undefined,
    },
    llm: {
      listProviders: () => [{ id: 'test', name: 'Test' }],
      listModels: async () => [{ id: 'temporary', provider: 'test', name: 'Temporary' }],
      async *stream(request: any) {
        const prompt = JSON.parse(request.messages.at(-1).content[0].text)
        if ('editableText' in prompt) {
          editRequests.push({ model: request.model, prompt })
          yield { type: 'text-delta', text: '{"replacement":"Updated"}', index: 0 }
        } else if (prompt.question === '请直接修改所选文字。') {
          yield { type: 'text-delta', text: 'CODE_RULER_', index: 0 }
          yield { type: 'text-delta', text: 'EDIT_REQUEST', index: 0 }
        } else {
          yield { type: 'text-delta', text: '讨论回答', index: 0 }
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    } as DshPluginContext['llm'],
    webServer: {
      register(route) {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    },
    connection: { requestRejection: (req) => req.headers['x-auth'] === 'ok' ? undefined : 401 },
  }
  const dispose = registerCodeRulerHttpApi(ctx, () => db)
  try {
    const proposals = new ProposalService(db)
    const reviews = new HunkReviewService(db)
    const discussion = '/code-ruler/reviews/question'
    for (const action of ['ask', 'edit'] as const) {
      const proposalId = `SP-discussion-${action}`
      assert.ok(proposals.createProposal({
        ...binding, proposalId, title: action, rationale: 'Test scoped revision', evidenceVersion: '1',
        changes: [{ path: 'SPEC.md', afterText: 'Target stays in scope.\n' }],
      }).ok)
      const annotation = reviews.addAnnotation(binding, {
        proposalId, revision: 1, filePath: 'SPEC.md', lineSide: 'new', kind: 'question', startOffset: 0, endOffset: 6, comment: '',
      })
      const other = reviews.addAnnotation(binding, {
        proposalId, revision: 1, filePath: 'SPEC.md', lineSide: 'new', kind: 'question', startOffset: 7, endOffset: 12, comment: '',
      })
      const params = { sessionId, annotationId: annotation.annotationId }
      const post = (message: Record<string, unknown>) => callRoute(routes, discussion, 'POST', { ...params, ...message })
      const read = (annotationId = annotation.annotationId) => callRoute(
        routes, `${discussion}?${new URLSearchParams({ sessionId, annotationId })}`, 'GET',
      )
      await post({ action: 'ask', question: '先解释一下。' })
      await callRoute(routes, discussion, 'POST', { sessionId, annotationId: other.annotationId, action: 'ask', question: '保留这条。' })
      await setImmediate()
      assert.equal((await read()).json.messages.at(-1).text, '讨论回答')
      assert.equal((await post({ action, question: '请直接修改所选文字。', model: { provider: 'test', model: 'temporary' } })).status, 200)
      await setImmediate()
      const revised = proposals.getReview({ ...binding, proposalId })
      assert.equal(revised?.revision, 2)
      assert.equal(revised?.files[0].afterText, 'Updated stays in scope.\n')
      assert.equal((await read()).status, 404)
      assert.equal((await read(other.annotationId)).json.messages.at(-1).text, '讨论回答')
      assert.equal(editRequests.at(-1)?.model, 'temporary')
      assert.equal(editRequests.at(-1)?.prompt.instruction, '请直接修改所选文字。')
      assert.deepEqual(editRequests.at(-1)?.prompt.discussionContext, [
        { role: 'user', text: '先解释一下。' },
        { role: 'assistant', text: '讨论回答' },
      ])
    }
  } finally {
    dispose()
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a Spec child review request lights only its root session until the proposal is resolved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-session-review-'))
  const db = new StateDatabase(join(root, 'db'))
  const wt = join(root, 'wt')
  mkdirSync(wt)
  try {
    const routes = new Map<string, (req: any, res: any) => any>()
    const tools = new Map<string, DshToolDefinition>()
    const ctx: DshPluginContext = {
      commands: { register: () => () => {} },
      webServer: {
        register: (route) => {
          routes.set(route.path, route.handler)
          return () => routes.delete(route.path)
        },
      },
      connection: { requestRejection: (req) => (req.headers['x-auth'] === 'ok' ? undefined : 401) },
      tools: {
        register(definition) {
          tools.set(definition.name, definition)
          return () => tools.delete(definition.name)
        },
        guard: () => () => {},
      },
    }
    registerCodeRulerHttpApi(ctx, () => db)
    registerSddTools(ctx, () => db)
    new UsageAnalyticsService(db).recordDispatchLineage({
      sessionId: 'helper-session', rootSessionId: 'root-session', parentSessionId: 'spec-session',
      projectRoot: wt, role: 'spec', tier: 'helper',
    })
    const invoke = (name: string, sessionId: string, args: Record<string, unknown>) => {
      const tool = tools.get(name)
      assert.ok(tool)
      return tool.execute(args, {
        name, callId: 'review-call', arguments: args, signal: new AbortController().signal,
        agent: { id: sessionId, session: { id: sessionId, header: { id: sessionId, cwd: wt, parentSession: 'spec-session' } } },
      })
    }
    const pending = (sessionId: string, authenticated = true) =>
      callRoute(routes, `${CODE_RULER_PENDING_REVIEWS_PATH}?sessionId=${sessionId}`, 'GET', undefined, authenticated)
    const binding = { projectRoot: wt, worktreeRoot: wt }
    const proposals = new ProposalService(db)
    const proposalId = 'SP-SESSION-REVIEW'
    const draft = proposals.createProposal({
      ...binding, proposalId, title: 'Pending review', rationale: 'Verify the notification',
      evidenceVersion: '1', changes: [{ path: 'spec.md', afterText: '# Draft\n' }],
      requestReviewNow: false,
    })
    assert.ok(draft.ok)
    assert.equal((await pending('root-session')).json.count, 0)

    await invoke('sdd_request_review', 'helper-session', { proposalId })
    assert.equal((await pending('root-session', false)).status, 401)
    assert.equal((await pending('root-session')).json.count, 1)
    assert.equal((await pending('spec-session')).json.count, 0)
    assert.equal((await pending('other-session')).json.count, 0)
    await invoke('sdd_request_review', 'other-session', { proposalId })
    assert.equal((await pending('root-session')).json.count, 1)

    const returnAction = {
      action: 'return_to_spec', projectRoot: wt, sessionId: 'root-session',
      proposalId, revision: 1, digest: draft.review.reviewDigest,
    }
    const missingFeedback = await callRoute(routes, CODE_RULER_REVIEWS_ACTION_PATH, 'POST', returnAction)
    assert.equal(missingFeedback.json.code, 'feedback_required')
    assert.equal((await pending('root-session')).json.count, 1)

    const returned = await callRoute(routes, CODE_RULER_REVIEWS_ACTION_PATH, 'POST', {
      ...returnAction, feedbackInConversation: true,
    })
    assert.equal(returned.status, 200)
    assert.equal(returned.json.review.state, 'returned')
    assert.match(returned.json.revisionPrompt, /当前会话中的用户意见/)
    assert.match(returned.json.revisionPrompt, /先等待用户补充/)
    assert.equal((await pending('root-session')).json.count, 0)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('archive outlines preserve CRLF line numbers and ignore indented code, open fences, and HTML blocks', () => {
  const markdown = [
    '    ~~~',
    '# 真实标题',
    '~~~md',
    '    ~~~',
    '# 围栏中的代码',
    '~~~',
    '<div>',
    '# HTML 中的字面量',
    '</div>',
    '',
    '   ## § 2 第二节 ##',
    '\t# 缩进代码',
    '#\u00a0不是标题',
  ].join('\r\n')
  assert.deepEqual(parseMarkdownOutline(markdown), [
    { heading: '真实标题', level: 1, line: 2, clauseId: null },
    { heading: '§ 2 第二节', level: 2, line: 11, clauseId: '§2' },
  ])
})

test('archive overview and detail share exact file identity across path casing', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-archive-casing-'))
  const db = new StateDatabase(join(root, 'db'))
  const worktreeRoot = join(root, 'wt')
  try {
    mkdirSync(join(worktreeRoot, 'docs'), { recursive: true })
    mkdirSync(join(worktreeRoot, '.dsh'), { recursive: true })
    const binding = { projectRoot: worktreeRoot, worktreeRoot }
    const upper = 'docs/SPEC.md'
    const lower = 'docs/spec.md'
    const upperBody = '# Upper document\n'
    writeFileSync(join(worktreeRoot, upper), upperBody)
    const sameFile = existsSync(join(worktreeRoot, lower))
    const lowerBody = sameFile ? upperBody : '# Separate lower document\n\nSecond paragraph.\n'
    if (!sameFile) writeFileSync(join(worktreeRoot, lower), lowerBody)
    writeFileSync(join(worktreeRoot, '.dsh', 'spec-dev-drift.json'), JSON.stringify({
      schemaVersion: 1, specFiles: [upper], approval: { requiredFor: [] }, auditOn: [], verification: [],
    }))

    const archive = new ArchiveService(db)
    const lowerDraft = archive.saveDocument(binding, {
      path: lower, mode: 'propose', content: `${lowerBody}\nMore detail.\n`, title: 'Saved lowercase title', rationale: 'Fixture.',
    })
    assert.ok(lowerDraft.ok)
    const result = archive.listArchivesWithDocument(binding, upper)
    const upperSummary = result.documents.find((doc) => doc.path === upper)
    const upperHash = createHash('sha256').update(upperBody).digest('hex')
    assert.equal(upperSummary?.sha256, upperHash)
    assert.equal(upperSummary?.title, sameFile ? 'Saved lowercase title' : 'Upper document')
    assert.equal(result.activeDocument?.sha256, upperHash)
    assert.equal(result.activeDocument?.content, upperBody)
    assert.equal(result.activeDocument?.title, upperSummary?.title)

    const lowerDetail = archive.getDocumentDetail(binding, lower)
    assert.equal(lowerDetail?.title, 'Saved lowercase title')
    assert.equal(lowerDetail?.content, lowerBody)
    assert.equal(lowerDetail?.history.length, 1)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('reviews return fresh snapshots after Spec submits a draft or revision and skip unchanged workspaces', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-review-changes-'))
  const db = new StateDatabase(join(root, 'db'))
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  const wt = join(root, 'wt')
  const other = join(root, 'other')
  mkdirSync(wt)
  mkdirSync(other)
  const binding = { projectRoot: wt, worktreeRoot: wt }
  const routes = new Map<string, (req: any, res: any) => any>()
  const ctx: DshPluginContext = {
    commands: { register: () => () => {} },
    webServer: {
      register: (route) => {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    },
    connection: { requestRejection: (req) => (req.headers['x-auth'] === 'ok' ? undefined : 401) },
  }
  t.after(registerCodeRulerHttpApi(ctx, () => db))
  const reviews = (params: Record<string, string>, authenticated = true) =>
    callRoute(routes, `${CODE_RULER_REVIEWS_PATH}?${new URLSearchParams(params)}`, 'GET', undefined, authenticated)
  const initial = await reviews({})
  assert.equal(initial.status, 200)
  assert.equal(initial.json.projectRoot, null)
  assert.equal(typeof initial.json.changeToken, 'string')
  assert.deepEqual((await reviews({ since: initial.json.changeToken })).json, {
    changeToken: initial.json.changeToken,
    unchanged: true,
  })

  const proposals = new ProposalService(db)
  const input = {
    ...binding,
    proposalId: 'SP-REFRESH',
    title: 'Review refresh',
    rationale: 'Initial draft',
    evidenceVersion: '1',
    changes: [{ path: 'spec.md', afterText: '# Draft\n' }],
    requestReviewNow: false,
  }
  assert.ok(proposals.createProposal(input).ok)
  const draft = await reviews({ projectRoot: wt, since: initial.json.changeToken })
  assert.equal(draft.status, 200)
  assert.equal(draft.json.activeReview.state, 'draft')
  assert.equal(draft.json.activeReview.files[0].afterText, '# Draft\n')

  assert.ok(proposals.createProposal({ ...input, projectRoot: other, worktreeRoot: other }).ok)
  const snapshots = t.mock.method(ProposalService.prototype, 'getReview')
  const knownProjects = t.mock.method(ArchiveService.prototype, 'listKnownProjects')
  try {
    const since = draft.json.changeToken
    const same = await reviews({ projectRoot: wt, since })
    assert.equal(same.status, 200)
    assert.deepEqual(same.json, { changeToken: since, unchanged: true })
    assert.equal(snapshots.mock.callCount(), 0)
    assert.equal(knownProjects.mock.callCount(), 0)
    assert.equal((await reviews({ projectRoot: wt, since }, false)).status, 401)
  } finally {
    snapshots.mock.restore()
    knownProjects.mock.restore()
  }

  assert.ok(proposals.requestReview({ ...binding, proposalId: input.proposalId }).ok)
  const submitted = await reviews({ projectRoot: wt, since: draft.json.changeToken })
  assert.notEqual(submitted.json.changeToken, draft.json.changeToken)
  assert.equal(submitted.json.activeReview.revision, 1)
  assert.equal(submitted.json.activeReview.state, 'pending_review')
  assert.equal(submitted.json.activeReview.reviewDigest, draft.json.activeReview.reviewDigest)

  assert.ok(proposals.reviseProposal({
    ...input, rationale: 'Revised proposal', requestReviewNow: true,
    changes: [{ path: 'spec.md', afterText: '# Revised\n' }],
  }).ok)
  const revised = await reviews({ projectRoot: wt, since: submitted.json.changeToken })
  assert.notEqual(revised.json.changeToken, submitted.json.changeToken)
  assert.equal(revised.json.activeReview.revision, 2)
  assert.equal(revised.json.activeReview.files[0].afterText, '# Revised\n')

  const historical = await reviews({ projectRoot: wt, proposalId: input.proposalId, revision: '1', since: revised.json.changeToken })
  assert.notEqual(historical.json.changeToken, revised.json.changeToken)
  assert.equal(historical.json.activeReview.revision, 1)
  assert.deepEqual((await reviews({ projectRoot: wt, proposalId: input.proposalId, revision: '1', since: historical.json.changeToken })).json, {
    changeToken: historical.json.changeToken,
    unchanged: true,
  })
})

test('reconstructSelectedFileText preserves exact bytes across partial cherry-picks, CRLF, no-EOF newline, add, and delete', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-hunk-recon-'))
  const db = new StateDatabase(join(root, 'db'))
  const wt = join(root, 'wt')
  mkdirSync(wt, { recursive: true })
  try {
    const proposals = new ProposalService(db)
    const beforeDoc = [
      '# Spec Header',
      '',
      'line 1 old',
      'line 2 keep',
      'line 3 keep',
      'line 4 keep',
      'line 5 keep',
      'line 6 keep',
      'line 7 keep',
      'line 8 keep',
      'line 9 keep',
      'line 10 old',
      'line 11 keep',
      'line 12 keep',
      'line 13 keep',
      'line 14 keep',
      'line 15 keep',
      'line 16 keep',
      'line 17 keep',
      'line 18 keep',
      'line 19 old',
    ].join('\r\n') // Notice CRLF + no trailing newline

    const afterDoc = [
      '# Spec Header',
      '',
      'line 1 NEW_A',
      'line 2 keep',
      'line 3 keep',
      'line 4 keep',
      'line 5 keep',
      'line 6 keep',
      'line 7 keep',
      'line 8 keep',
      'line 9 keep',
      'line 10 NEW_B',
      'line 11 keep',
      'line 12 keep',
      'line 13 keep',
      'line 14 keep',
      'line 15 keep',
      'line 16 keep',
      'line 17 keep',
      'line 18 keep',
      'line 19 NEW_C\n',
    ].join('\r\n')

    writeFileSync(join(wt, 'multi.md'), beforeDoc, 'utf8')
    const created = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-MULTI',
      title: 'Three separated hunks',
      rationale: 'Test partial reconstruction',
      evidenceVersion: 'ev-1',
      changes: [{ path: 'multi.md', afterText: afterDoc }],
    })
    assert.equal(created.ok, true)
    const file = created.review.files[0]
    assert.equal(file.hunks.length, 3)

    // All hunks selected -> byte-for-byte identical to afterDoc
    const allRes = reconstructSelectedFileText(file, new Set([0, 1, 2]))
    assert.equal(allRes.ok, true)
    if (allRes.ok) {
      assert.equal(allRes.changed, true)
      assert.equal(allRes.afterText, afterDoc)
    }

    // Only hunk 0 and hunk 2 selected -> hunk 1 keeps 'line 10 old'
    const partialRes = reconstructSelectedFileText(file, new Set([0, 2]))
    assert.equal(partialRes.ok, true)
    if (partialRes.ok) {
      assert.equal(partialRes.changed, true)
      assert.match(partialRes.afterText!, /line 1 NEW_A/)
      assert.match(partialRes.afterText!, /line 10 old/)
      assert.doesNotMatch(partialRes.afterText!, /line 10 NEW_B/)
      assert.match(partialRes.afterText!, /line 19 NEW_C/)
    }

    // Tampered hunk line must fail closed with hunk_mismatch
    const tampered = {
      ...file,
      hunks: [
        {
          ...file.hunks[0],
          lines: file.hunks[0].lines.map((l) =>
            l.kind === 'del' ? { ...l, content: 'TAMPERED_CONTENT' } : l,
          ),
        },
      ],
    }
    const badRes = reconstructSelectedFileText(tampered, new Set([0]))
    assert.equal(badRes.ok, false)
    if (!badRes.ok) {
      assert.equal(badRes.kind, 'hunk_mismatch')
    }
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('HunkReviewService supports Word-style annotations, partial hunk approval + rebase, and return_to_spec', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-hunk-svc-'))
  const db = new StateDatabase(join(root, 'db'))
  const wt = join(root, 'wt')
  mkdirSync(join(wt, 'specs'), { recursive: true })
  try {
    const initialSpec = [
      '# Software Spec',
      'REQ-1: initial',
      'pad1',
      'pad2',
      'pad3',
      'pad4',
      'pad5',
      'pad6',
      'pad7',
      'pad8',
      'REQ-2: initial',
      'end',
      '',
    ].join('\n')
    const proposedSpec = initialSpec
      .replace('REQ-1: initial', 'REQ-1: approved-first')
      .replace('REQ-2: initial', 'REQ-2: needs-wording-fix')

    writeFileSync(join(wt, 'specs', 'app.md'), initialSpec, 'utf8')
    const binding = { projectRoot: wt, worktreeRoot: wt }
    const proposals = new ProposalService(db)
    const revSvc = new HunkReviewService(db)

    const p = proposals.createProposal({
      ...binding,
      proposalId: 'SP-SPEC-1',
      title: 'Update REQ-1 & REQ-2',
      rationale: 'Tighten contracts',
      evidenceVersion: 'ev-rev-1',
      changes: [{ path: 'specs/app.md', afterText: proposedSpec }],
      requestReviewNow: true,
    })
    assert.equal(p.ok, true)
    assert.equal(p.review.files[0].hunks.length, 2)

    // Add annotation on hunk 0 (will be resolved) and hunk 1 (will migrate to rev 2!)
    const a0 = revSvc.addAnnotation(binding, {
      proposalId: 'SP-SPEC-1',
      revision: 1,
      filePath: 'specs/app.md',
      hunkIndex: 0,
      lineSide: 'new',
      lineNumber: 2,
      quote: 'REQ-1: approved-first',
      comment: 'Looks good to ship now.',
    })
    const a1 = revSvc.addAnnotation(binding, {
      proposalId: 'SP-SPEC-1',
      revision: 1,
      filePath: 'specs/app.md',
      hunkIndex: 1,
      lineSide: 'new',
      lineNumber: 11,
      quote: 'REQ-2: needs-wording-fix',
      comment: 'Clarify error code 422 here.',
    })
    assert.ok(a0.annotationId && a1.annotationId)
    revSvc.updateAnnotation(a1.annotationId, 'Clarify HTTP 422 JSON error schema.')

    // Approve ONLY hunk #0!
    const partRes = revSvc.approveSelectedHunks(binding, {
      proposalId: 'SP-SPEC-1',
      revision: 1,
      digest: p.review.reviewDigest,
      selectedHunks: [{ path: 'specs/app.md', hunkIndex: 0 }],
      sessionId: 'sess-ui-1',
    })
    assert.equal(partRes.ok, true)
    if (partRes.ok) {
      assert.equal(partRes.mode, 'approve_selected')
      assert.equal(partRes.appliedHunkCount, 1)
      assert.equal(partRes.remainingHunkCount, 1)
      assert.ok(partRes.review)
      assert.equal(partRes.review.revision, 2)
      assert.equal(partRes.review.files[0].hunks.length, 1)
      // Migrated annotation now lives on rev 2 with remapped hunkIndex = 0!
      assert.equal(partRes.annotations.length, 1)
      assert.equal(partRes.annotations[0].hunkIndex, 0)
      assert.equal(partRes.annotations[0].status, 'open')
      assert.equal(partRes.annotations[0].comment, 'Clarify HTTP 422 JSON error schema.')
    }

    // Verify disk has REQ-1 updated and REQ-2 untouched!
    const diskMid = readFileSync(join(wt, 'specs', 'app.md'), 'utf8')
    assert.match(diskMid, /REQ-1: approved-first/)
    assert.match(diskMid, /REQ-2: initial/)

    // Now return the remaining rebased revision 2 with its migrated annotation to Spec!
    const v2 = proposals.getReview({ ...binding, proposalId: 'SP-SPEC-1', revision: 2 })!
    const retRes = revSvc.returnWithAnnotations(binding, {
      proposalId: 'SP-SPEC-1',
      revision: 2,
      digest: v2.reviewDigest,
      generalComment: '请按批注调整 REQ-2 后重新提交。',
      sessionId: 'sess-ui-1',
    })
    assert.equal(retRes.ok, true)
    if (retRes.ok) {
      assert.equal(retRes.annotationCount, 1)
      assert.match(retRes.revisionPrompt, /SP-SPEC-1@2/)
      assert.match(retRes.revisionPrompt, /Clarify HTTP 422 JSON error schema\./)
      assert.equal(retRes.review?.state, 'returned')
      assert.equal(retRes.annotations[0].status, 'submitted')
    }
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('ArchiveService discovers categorized governance files, parses clause outlines, traces history, saves proposals, and updates precedents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-archives-'))
  const db = new StateDatabase(join(root, 'db'))
  const wt = join(root, 'wt')
  mkdirSync(join(wt, 'specs'), { recursive: true })
  mkdirSync(join(wt, 'docs'), { recursive: true })
  mkdirSync(join(wt, '.dsh'), { recursive: true })
  try {
    writeFileSync(
      join(wt, '.dsh', 'spec-dev-drift.json'),
      JSON.stringify({
        schemaVersion: 1,
        specFiles: ['specs/software-spec.md', 'docs/dev-standards.md'],
        approval: { requiredFor: ['specs/software-spec.md'] },
        auditOn: ['spec-meaning-change'],
        verification: [],
      }),
      'utf8',
    )
    writeFileSync(
      join(wt, 'specs', 'software-spec.md'),
      '# 软件核心规范\n\n## §1 总览\n\n### REQ-01 登录鉴权\n必须校验签名。\n',
      'utf8',
    )
    writeFileSync(
      join(wt, 'docs', 'dev-standards.md'),
      '# 开发规范\n\n## DEV-01 错误处理\n不得吞掉异常。\n',
      'utf8',
    )
    writeFileSync(
      join(wt, 'docs', 'precedents.md'),
      '# 判例法文档\n\n## PREC-01 临时白名单\n记录历次例外裁决。\n',
      'utf8',
    )

    const cases = new CaseService(db)
    cases.recordCase({
      projectRoot: wt,
      worktreeRoot: wt,
      caseId: 'CASE-ARC-1',
      source: { sourceEvent: 'git', changeId: 'c1', sourceType: 'pr' },
      intent: 'Emergency token TTL adjustment',
      diffRef: 'specs/software-spec.md#L3',
      anchors: { file: 'specs/software-spec.md', line: 3 },
      scope: {},
    })
    cases.registerPrecedent({
      projectRoot: wt,
      precedentId: 'PREC-ARC-1',
      caseIds: ['CASE-ARC-1'],
      rulingText: 'Allow 1-time hotfix exception for token TTL.',
      decisionSource: { actor: 'maintainer' },
      targetObject: 'specs/software-spec.md',
      allowedOperation: 'ttl_override',
      validFrom: '2025-01-01T00:00:00.000Z',
      validUntil: '2035-01-01T00:00:00.000Z',
      maxUses: 2,
    })

    const routes = new Map<string, (req: any, res: any) => any>()
    const ctx: DshPluginContext = {
      commands: { register: () => () => {} },
      webServer: {
        register: (route) => {
          routes.set(route.path, route.handler)
          return () => routes.delete(route.path)
        },
      },
      connection: {
        requestRejection: (req) => (req.headers['x-auth'] === 'ok' ? undefined : 401),
      },
    }
    const dispose = registerCodeRulerHttpApi(ctx, () => db)

    // 1. Auth check
    const unauth = await callRoute(routes, CODE_RULER_ARCHIVES_PATH, 'GET', undefined, false)
    assert.equal(unauth.status, 401)

    // 2. GET /code-ruler/archives lists categorized documents, cases & precedents
    const arcList = await callRoute(
      routes,
      `${CODE_RULER_ARCHIVES_PATH}?projectRoot=${encodeURIComponent(wt)}&path=${encodeURIComponent('specs/software-spec.md')}`,
      'GET',
    )
    assert.equal(arcList.status, 200)
    const cats = new Map<string, string>(
      arcList.json.documents.map((d: any) => [d.path, d.category]),
    )
    assert.equal(cats.get('specs/software-spec.md'), 'software_spec')
    assert.equal(cats.get('docs/dev-standards.md'), 'dev_spec')
    assert.equal(cats.get('docs/precedents.md'), 'precedent_doc')
    assert.equal(arcList.json.precedents.length, 1)
    assert.equal(arcList.json.cases.length, 1)
    assert.equal(arcList.json.activeDocument.protected, true)
    assert.equal(arcList.json.activeDocument.outline.length, 3)
    assert.equal(arcList.json.activeDocument.outline[1].clauseId, '§1')
    assert.equal(arcList.json.activeDocument.outline[2].clauseId, 'REQ-01')

    // 3. POST /code-ruler/archives/save in propose mode -> creates pending_review proposal without mutating disk
    const savePropose = await callRoute(routes, CODE_RULER_ARCHIVES_SAVE_PATH, 'POST', {
      projectRoot: wt,
      path: 'specs/software-spec.md',
      content: '# 软件核心规范\n\n## §1 登录鉴权 REQ-01\n必须校验签名与时间戳。\n',
      rationale: '补充时间戳防重放约束',
      mode: 'propose',
    })
    assert.equal(savePropose.status, 200)
    assert.equal(savePropose.json.mode, 'propose')
    assert.match(readFileSync(join(wt, 'specs', 'software-spec.md'), 'utf8'), /必须校验签名。\n/)

    // 4. Approve that proposal via /code-ruler/reviews/action -> appears in document history!
    const revGet = await callRoute(
      routes,
      `${CODE_RULER_REVIEWS_PATH}?projectRoot=${encodeURIComponent(wt)}`,
      'GET',
    )
    assert.equal(revGet.status, 200)
    assert.equal(revGet.json.activeReview.proposalId, savePropose.json.proposalId)

    const revApp = await callRoute(routes, CODE_RULER_REVIEWS_ACTION_PATH, 'POST', {
      projectRoot: wt,
      action: 'approve_all',
      proposalId: revGet.json.activeReview.proposalId,
      revision: revGet.json.activeReview.revision,
      digest: revGet.json.activeReview.reviewDigest,
    })
    assert.equal(revApp.status, 200)
    assert.match(readFileSync(join(wt, 'specs', 'software-spec.md'), 'utf8'), /必须校验签名与时间戳/)

    // Direct apply mode creates audit trail immediately
    const saveApply = await callRoute(routes, CODE_RULER_ARCHIVES_SAVE_PATH, 'POST', {
      projectRoot: wt,
      path: 'docs/custom-rule.md',
      category: 'dev_spec',
      content: '# 自定义工程准则\n',
      rationale: '新增工程档案',
      mode: 'apply_now',
      registerInSpecFiles: true,
      protectWithApproval: true,
    })
    assert.equal(saveApply.status, 200)
    assert.equal(saveApply.json.detail.history.length, 1)
    assert.equal(saveApply.json.detail.protected, true)

    // Annotate endpoint validation + CRUD
    const annAdd = await callRoute(routes, CODE_RULER_REVIEWS_ANNOTATE_PATH, 'POST', {
      projectRoot: wt,
      action: 'add',
      proposalId: savePropose.json.proposalId,
      revision: 1,
      filePath: 'specs/software-spec.md',
      comment: 'Historical note',
    })
    assert.equal(annAdd.status, 200)

    // Precedent update + revoke
    const precUpd = await callRoute(routes, CODE_RULER_ARCHIVES_PRECEDENT_PATH, 'POST', {
      projectRoot: wt,
      precedentId: 'PREC-ARC-1',
      action: 'update_ruling',
      rulingText: 'Updated precedent ruling text',
    })
    assert.equal(precUpd.status, 200)
    assert.equal(precUpd.json.precedent.rulingText, 'Updated precedent ruling text')

    const precRev = await callRoute(routes, CODE_RULER_ARCHIVES_PRECEDENT_PATH, 'POST', {
      projectRoot: wt,
      precedentId: 'PREC-ARC-1',
      action: 'revoke',
    })
    assert.equal(precRev.status, 200)
    assert.equal(precRev.json.precedent.revoked, true)

    const archives = new ArchiveService(db)
    const refreshedDoc = archives.getDocumentDetail({ projectRoot: wt, worktreeRoot: wt }, 'specs/software-spec.md')
    assert.equal(refreshedDoc?.history.length, 1)
    assert.equal(refreshedDoc?.history[0].applyStatus, 'applied')

    dispose()
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
