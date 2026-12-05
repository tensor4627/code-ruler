import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { attachUsageListener, UsageAnalyticsService } from '../src/analytics/usage.ts'
import { RoleSettingsService } from '../src/config/role-settings.ts'
import { computePathId } from '../src/core/digest.ts'
import { registerSddCommand } from '../src/host/commands.ts'
import { registerAutoDispatch } from '../src/host/dispatch.ts'
import { recordReviewFocus } from '../src/host/review-focus.ts'
import type {
  DshCommandDefinition,
  DshHttpIncomingRequest,
  DshHttpServerResponse,
  DshPluginContext,
  DshToolDefinition,
} from '../src/host/dsh-types.ts'
import {
  CODE_RULER_ANALYTICS_CLEAR_PATH,
  CODE_RULER_ANALYTICS_PATH,
  CODE_RULER_STATE_PATH,
  registerCodeRulerHttpApi,
} from '../src/host/http-api.ts'
import { TrustedApprovalAdapter } from '../src/host/trusted-approval.ts'
import { StateDatabase } from '../src/storage/db.ts'

interface RegisteredRoute {
  readonly kind: 'exact' | 'prefix'
  readonly path: string
  readonly handler: (req: DshHttpIncomingRequest & AsyncIterable<Buffer>, res: DshHttpServerResponse) => void | Promise<void>
}

async function invokeRoute(
  routes: Map<string, RegisteredRoute>,
  urlPath: string,
  method: 'GET' | 'POST',
  options: {
    readonly headers?: Record<string, string>
    readonly body?: unknown
  } = {},
): Promise<{ readonly status: number; readonly json: any }> {
  const exactPath = urlPath.split('?')[0]
  const route = routes.get(exactPath)
  assert.ok(route, `Expected route ${exactPath} to be registered`)

  const payloadStr =
    options.body === undefined
      ? ''
      : typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body)

  const stream = Readable.from(payloadStr ? [Buffer.from(payloadStr, 'utf8')] : []) as unknown as DshHttpIncomingRequest & AsyncIterable<Buffer>
  const reqObj = Object.assign(stream, {
    method,
    url: urlPath,
    headers: {
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
  })

  let statusCode = 200
  const respHeaders: Record<string, string> = {}
  let chunks = ''
  const res: DshHttpServerResponse = {
    get statusCode() {
      return statusCode
    },
    set statusCode(code: number) {
      statusCode = code
    },
    setHeader(name: string, value: string) {
      respHeaders[name.toLowerCase()] = value
    },
    end(chunk?: string | Uint8Array) {
      if (chunk) {
        chunks += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      }
    },
  }

  await route.handler(reqObj, res)
  const json = chunks ? JSON.parse(chunks) : null
  return { status: statusCode, json }
}

test('RoleSettingsService manages primary + sub-subagent tiers, runtime preferences, and project overrides', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdd-ctrl-settings-'))
  const db = new StateDatabase(dir)
  try {
    const svc = new RoleSettingsService(db)
    const prefs0 = svc.getRuntimePreferences()
    assert.equal(prefs0.autoDispatchEnabled, false)
    assert.equal(prefs0.maxParallelDev, 2)
    assert.equal(prefs0.allowRoleSubagents, true)

    svc.setProfileOverride('spec', { mode: 'explicit', provider: 'openai-codex', model: 'gpt-5', reasoningEffort: 'high' })
    svc.setProfileSubagentOverride('spec', { mode: 'explicit', provider: 'google', model: 'gemini-2.5-flash' })
    svc.setProjectSubagentOverride('/repo/demo', 'dev', { mode: 'explicit', provider: 'openai-codex', model: 'gpt-5-mini' })
    svc.updateRuntimePreferences({ autoDispatchEnabled: true, maxParallelDev: 3, allowRoleSubagents: false })

    const snap = svc.getControlPlaneSnapshot('/repo/demo')
    assert.equal(snap.preferences.autoDispatchEnabled, true)
    assert.equal(snap.preferences.maxParallelDev, 3)
    assert.equal(snap.preferences.allowRoleSubagents, false)
    assert.equal(snap.roles.spec.primary.model, 'gpt-5')
    assert.equal(snap.roles.spec.subagent.model, 'gemini-2.5-flash')
    assert.equal(snap.roles.dev.subagent.model, 'gpt-5-mini')

    svc.clearProfileSubagentOverride('spec')
    assert.equal(svc.getControlPlaneSnapshot('/repo/demo').roles.spec.subagent.mode, 'inherit')

    svc.resetAllPreferences()
    const resetProfileSnap = svc.getControlPlaneSnapshot()
    assert.equal(resetProfileSnap.preferences.autoDispatchEnabled, false)
    assert.equal(resetProfileSnap.roles.spec.primary.mode, 'inherit')
    assert.equal(svc.getControlPlaneSnapshot('/repo/demo').roles.dev.subagent.model, 'gpt-5-mini')
    svc.clearProjectSubagentOverride('/repo/demo', 'dev')
    assert.equal(svc.getControlPlaneSnapshot('/repo/demo').roles.dev.subagent.mode, 'inherit')
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('registerAutoDispatch toggles prompt section, routes depth-1 primary vs depth-2 helper, and enforces drift & depth limits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdd-ctrl-dispatch-'))
  const projDir = join(dir, 'proj')
  const db = new StateDatabase(join(dir, 'db'))
  try {
    const toolsMap = new Map<string, DshToolDefinition>()
    const spSections: Array<{ name: string; text: string | ((ctx: any) => string) }> = []
    const activations: Array<Record<string, unknown>> = []

    const ctx: DshPluginContext = {
      commands: { register: () => () => {} },
      tools: {
        register: (def) => {
          toolsMap.set(def.name, def)
          return () => toolsMap.delete(def.name)
        },
        guard: () => () => {},
      },
      subagents: {
        async startActivation(spec) {
          activations.push(spec)
          return {
            childId: `child-${activations.length}`,
            name: spec.name ?? `worker-${activations.length}`,
            result: Promise.resolve({ output: [], stopReason: 'end_turn' }),
            dispose: async () => {},
          }
        },
      },
      systemPrompt: {
        getSectionOrder: () => 500,
        section(def) {
          spSections.push(def)
          return () => {}
        },
      },
      llm: {
        listProviders: () => [{ id: 'openai-codex', name: 'Codex' }],
        listModels: async () => [{ provider: 'openai-codex', id: 'gpt-5', name: 'GPT-5' }],
        resolveCallConfig: async (cfg) => cfg,
      },
    }

    const dispose = registerAutoDispatch(ctx, () => db)
    const dispatchTool = toolsMap.get('sdd_dispatch')
    assert.ok(dispatchTool)
    assert.equal(spSections.length, 1)

    const rootAgent = {
      id: 'sess-root',
      session: {
        id: 'sess-root',
        header: { id: 'sess-root', cwd: projDir, delegationDepth: 0 },
        requestHeader: () => ({ config: { provider: 'openai-codex', model: 'gpt-5' } }),
      },
      options: { provider: 'openai-codex', model: 'gpt-5', subagentDepth: 0 },
    }

    // 1. Review marker help follows the focused session even with auto-dispatch disabled.
    const renderFn = spSections[0].text as (ctx: any) => string
    assert.equal(renderFn({ agent: rootAgent }), '')
    recordReviewFocus(rootAgent.session.id, 'SP-focused')
    const reviewPrompt = renderFn({ agent: rootAgent })
    assert.match(reviewPrompt, /sdd_review_markers/)
    assert.doesNotMatch(reviewPrompt, /sdd_dispatch/)
    const unfocusedAgent = { ...rootAgent, id: 'sess-unfocused', session: { ...rootAgent.session, id: 'sess-unfocused' } }
    assert.equal(renderFn({ agent: unfocusedAgent }), '')

    // 2. Enable autoDispatch + configure dev primary & dev subagent models
    const settings = new RoleSettingsService(db)
    settings.updateRuntimePreferences({ autoDispatchEnabled: true })
    settings.setProfileOverride('dev', { mode: 'explicit', provider: 'openai-codex', model: 'gpt-5-codex' })
    settings.setProfileSubagentOverride('dev', { mode: 'explicit', provider: 'google', model: 'gemini-2.5-flash' })

    const activePrompt = renderFn({ agent: rootAgent })
    for (const role of ['spec', 'dev', 'drift']) assert.ok(activePrompt.includes(`sdd_dispatch(role="${role}")`))
    assert.match(activePrompt, /sdd_review_markers/)

    // 3. Depth 0 root dispatches dev (tier=primary, maxDepth=2)
    const res1 = (await dispatchTool.execute(
      { role: 'dev', description: 'Fix parser', prompt: 'Fix edge case' },
      { callId: 'c1', name: 'sdd_dispatch', arguments: {}, agent: rootAgent, signal: new AbortController().signal },
    )) as any
    assert.equal(res1.ok, true)
    assert.equal(res1.tier, 'primary')
    assert.equal((activations[0].agentOptions as any).model, 'gpt-5-codex')
    assert.equal(activations[0].maxDepth, 2)

    // 4. Depth 1 dev child dispatches depth 2 helper -> uses dev.subagent model
    const devAgent = {
      id: res1.childId,
      session: {
        id: res1.childId,
        header: { id: res1.childId, cwd: projDir, parentSession: 'sess-root', delegationDepth: 1 },
      },
      options: { provider: 'openai-codex', model: 'gpt-5-codex', subagentDepth: 1 },
    }
    const res2 = (await dispatchTool.execute(
      { role: 'dev', mode: 'helper', description: 'Search call sites', prompt: 'Inspect callers' },
      { callId: 'c2', name: 'sdd_dispatch', arguments: {}, agent: devAgent, signal: new AbortController().signal },
    )) as any
    assert.equal(res2.ok, true)
    assert.equal(res2.tier, 'helper')
    assert.equal((activations[1].agentOptions as any).model, 'gemini-2.5-flash')

    // 5. Depth 2 helper cannot nest further
    const helperAgent = {
      id: res2.childId,
      session: {
        id: res2.childId,
        header: { id: res2.childId, cwd: projDir, parentSession: res1.childId, delegationDepth: 2 },
      },
      options: { subagentDepth: 2 },
    }
    const res3 = (await dispatchTool.execute(
      { role: 'dev', description: 'Too deep', prompt: 'Nope' },
      { callId: 'c3', name: 'sdd_dispatch', arguments: {}, agent: helperAgent, signal: new AbortController().signal },
    )) as any
    assert.equal(res3.ok, false)
    assert.equal(res3.error, 'MAX_DEPTH_EXCEEDED')

    // 6. Drift runs under sdd-drift-readonly (maxDepth=1) and cannot delegate
    const resDrift = (await dispatchTool.execute(
      { role: 'drift', description: 'Audit patch', prompt: 'Audit changes' },
      { callId: 'c4', name: 'sdd_dispatch', arguments: {}, agent: rootAgent, signal: new AbortController().signal },
    )) as any
    assert.equal(resDrift.ok, true)
    assert.equal(resDrift.preset, 'sdd-drift-readonly')
    assert.equal(activations[2].maxDepth, 1)
    assert.match((activations[2].prompt as { text: string }[])[0].text, /sdd_submit_audit/)

    const driftAgent = {
      id: resDrift.childId,
      session: {
        id: resDrift.childId,
        header: { id: resDrift.childId, cwd: projDir, agentPreset: 'sdd-drift-readonly', delegationDepth: 1 },
      },
    }
    const resDriftNested = (await dispatchTool.execute(
      { role: 'dev', description: 'Sneak edit', prompt: 'Nope' },
      { callId: 'c5', name: 'sdd_dispatch', arguments: {}, agent: driftAgent, signal: new AbortController().signal },
    )) as any
    assert.equal(resDriftNested.ok, false)
    assert.equal(resDriftNested.error, 'DRIFT_READONLY_DENIED')

    const resSpec = (await dispatchTool.execute(
      { role: 'spec', description: 'Draft a proposal', prompt: 'Clarify the review contract' },
      { callId: 'c6', name: 'sdd_dispatch', arguments: {}, agent: rootAgent, signal: new AbortController().signal },
    )) as any
    assert.equal(resSpec.ok, true)
    assert.match((activations[3].prompt as { text: string }[])[0].text, /sdd_propose.*sdd_request_review/)

    dispose()
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('UsageAnalyticsService + attachUsageListener record idempotent events and aggregate by role/tier/project/session', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdd-ctrl-usage-'))
  const db = new StateDatabase(dir)
  try {
    const emitter = new EventEmitter()
    const ctx: DshPluginContext = {
      commands: { register: () => () => {} },
      on: (ev, listener) => {
        emitter.on(ev, listener)
        return () => emitter.off(ev, listener)
      },
    }
    const dispose = attachUsageListener(ctx, () => db)
    const analytics = new UsageAnalyticsService(db)

    analytics.recordDispatchLineage({
      sessionId: 'spec-1',
      rootSessionId: 'root-1',
      parentSessionId: 'root-1',
      projectRoot: '/work/alpha',
      role: 'spec',
      tier: 'primary',
      provider: 'openai-codex',
      model: 'gpt-5',
    })
    analytics.recordDispatchLineage({
      sessionId: 'spec-helper-1',
      rootSessionId: 'root-1',
      parentSessionId: 'spec-1',
      projectRoot: '/work/alpha',
      role: 'spec',
      tier: 'helper',
      provider: 'google',
      model: 'gemini-2.5-flash',
    })

    // Fire duplicate event_seq for spec-1 (second emit must be deduplicated cleanly)
    const emitUsage = (sid: string, seq: number, cwd: string, provider: string, model: string, inp: number, out: number, cacheRead = 0) => {
      emitter.emit(
        'session/event',
        {
          id: sid,
          header: { id: sid, cwd },
          requestHeader: () => ({ config: { provider, model } }),
        },
        {
          type: 'assistant/message',
          seq,
          data: { usage: { inputTokens: inp, outputTokens: out, cacheReadTokens: cacheRead } },
        },
      )
    }

    emitUsage('root-1', 1, '/work/alpha', 'openai-codex', 'gpt-5', 1000, 200, 500)
    emitUsage('spec-1', 1, '/work/alpha', 'openai-codex', 'gpt-5', 600, 300, 100)
    emitUsage('spec-1', 1, '/work/alpha', 'openai-codex', 'gpt-5', 600, 300, 100) // Duplicate seq!
    emitUsage('spec-helper-1', 1, '/work/alpha', 'google', 'gemini-2.5-flash', 200, 100, 0)

    const summary = analytics.querySummary({ range: 'all' })
    assert.equal(summary.totals.calls, 3)
    assert.equal(summary.totals.totalTokens, 1700 + 1000 + 300) // 3000 exact!

    const specRole = summary.byRole.find((r) => r.role === 'spec')!
    assert.equal(specRole.totalTokens, 1300)
    assert.equal(specRole.primaryTokens, 1000)
    assert.equal(specRole.helperTokens, 300)

    assert.equal(summary.byProject.length, 1)
    assert.equal(summary.byProject[0].projectId, computePathId('/work/alpha'))
    assert.equal(summary.bySession.length, 1)
    assert.equal(summary.bySession[0].rootSessionId, 'root-1')

    const cleared = analytics.clearUsage()
    assert.equal(cleared.deletedCount, 3)
    assert.equal(analytics.querySummary().totals.calls, 0)

    dispose()
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('HTTP API routes enforce connection.requestRejection and /sdd mode|stats|settings commands work end-to-end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdd-ctrl-http-'))
  const db = new StateDatabase(dir)
  try {
    const routes = new Map<string, RegisteredRoute>()
    const commands = new Map<string, DshCommandDefinition>()
    const ctx: DshPluginContext = {
      commands: {
        register: (def) => {
          commands.set(def.name, def)
          return () => commands.delete(def.name)
        },
      },
      webServer: {
        register: (route) => {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
      connection: {
        requestRejection: (req) => (req.headers['x-auth'] === 'ok' ? undefined : 401),
      },
      llm: {
        listProviders: () => [{ id: 'empty', name: 'Unavailable' }, { id: 'openai-codex', name: 'Codex' }],
        listModels: async (provider) => provider === 'openai-codex' ? [{ provider, id: 'gpt-5', name: 'GPT-5' }] : [],
        resolveModelInfo: async () => ({
          provider: 'openai-codex',
          id: 'gpt-5',
          name: 'GPT-5',
          reasoning: { efforts: [{ id: 'medium' }, { id: 'high' }], defaultEffort: 'medium' },
        }),
      },
    }

    const disposeHttp = registerCodeRulerHttpApi(ctx, () => db)
    const disposeCmd = registerSddCommand(ctx, () => db, new TrustedApprovalAdapter())

    // Unauthenticated requests are rejected cleanly with 401
    const unauthState = await invokeRoute(routes, CODE_RULER_STATE_PATH, 'GET')
    assert.equal(unauthState.status, 401)
    const unauthAnalytics = await invokeRoute(routes, CODE_RULER_ANALYTICS_PATH, 'GET')
    assert.equal(unauthAnalytics.status, 401)

    // Authenticated GET + POST /code-ruler/state
    const authHeaders = { 'x-auth': 'ok' }
    const s0 = await invokeRoute(routes, CODE_RULER_STATE_PATH, 'GET', { headers: authHeaders })
    assert.equal(s0.status, 200)
    assert.equal(s0.json.preferences.autoDispatchEnabled, false)
    assert.deepEqual(s0.json.catalog.providers[0].models, [])
    assert.deepEqual(s0.json.catalog.providers[1].models[0].efforts, ['medium', 'high'])

    const s1 = await invokeRoute(routes, CODE_RULER_STATE_PATH, 'POST', {
      headers: authHeaders,
      body: {
        preferences: { autoDispatchEnabled: true, maxParallelDev: 4 },
        roles: { dev: {
          primary: { mode: 'explicit', provider: 'openai-codex', model: 'gpt-5', reasoningEffort: 'high' },
          subagent: { mode: 'explicit', provider: 'openai-codex', model: 'gpt-5', reasoningEffort: 'medium' },
        } },
      },
    })
    assert.equal(s1.status, 200)
    assert.equal(s1.json.preferences.autoDispatchEnabled, true)
    assert.equal(s1.json.preferences.maxParallelDev, 4)
    assert.equal(s1.json.roles.dev.primary.reasoningEffort, 'high')
    assert.equal(s1.json.roles.dev.subagent.model, 'gpt-5')

    // Analytics GET + POST clear
    new UsageAnalyticsService(db).recordUsageEvent({
      sessionId: 'r1',
      eventSeq: 1,
      rootSessionId: 'r1',
      projectRoot: '/proj/x',
      role: 'lead',
      tier: 'primary',
      provider: 'openai-codex',
      model: 'gpt-5',
      usage: { inputTokens: 120, outputTokens: 30 },
    })
    const a1 = await invokeRoute(routes, `${CODE_RULER_ANALYTICS_PATH}?range=all`, 'GET', { headers: authHeaders })
    assert.equal(a1.status, 200)
    assert.equal(a1.json.totals.totalTokens, 150)

    const ac = await invokeRoute(routes, CODE_RULER_ANALYTICS_CLEAR_PATH, 'POST', {
      headers: authHeaders,
      body: {},
    })
    assert.equal(ac.status, 200)
    assert.equal(ac.json.deletedCount, 1)

    // /sdd mode off & /sdd stats
    const sddCmd = commands.get('sdd')!
    const modeOffRes = await sddCmd.handler({
      commandId: 'cmd-1',
      agent: { id: 'root', session: { id: 'root', header: { id: 'root', cwd: dir } } },
      rawInput: 'mode off',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(modeOffRes.kind, 'success')
    assert.equal(new RoleSettingsService(db).getRuntimePreferences().autoDispatchEnabled, false)

    const statsRes = await sddCmd.handler({
      commandId: 'cmd-2',
      agent: { id: 'root', session: { id: 'root', header: { id: 'root', cwd: dir } } },
      rawInput: 'stats all',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(statsRes.kind, 'success')
    assert.match(statsRes.text ?? '', /Token/)

    disposeHttp()
    disposeCmd()
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
