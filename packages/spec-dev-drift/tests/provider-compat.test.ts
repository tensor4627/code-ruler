import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { RoleSettingsService } from '../src/config/role-settings.ts'
import { registerSddCommand } from '../src/host/commands.ts'
import type { DshCommandInvocation, DshCommandResult, DshToolDefinition } from '../src/host/dsh-types.ts'
import { apply } from '../src/host/index.ts'
import { TrustedApprovalAdapter } from '../src/host/trusted-approval.ts'
import { resolveRoleModel } from '../src/roles/model-policy.ts'
import { StateDatabase } from '../src/storage/db.ts'

const DSH_ALLOWED_SCHEMA_KEYWORDS = new Set([
  'type',
  'oneOf',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'description',
  'title',
  'default',
  'examples',
])

const VALID_SINGLE_SCHEMA_TYPES = new Set([
  'object',
  'array',
  'string',
  'number',
  'integer',
  'boolean',
  'null',
])

function assertGeminiAndDshCompatibleSchema(node: Record<string, unknown>, path: string): void {
  for (const key of Object.keys(node)) {
    assert.ok(
      DSH_ALLOWED_SCHEMA_KEYWORDS.has(key),
      `${path}.${key} must belong to DSH enforced JSON Schema subset`,
    )
  }

  assert.ok(Object.hasOwn(node, 'type'), `${path} must declare explicit scalar/object/array type`)
  assert.equal(typeof node.type, 'string', `${path}.type must be a single string (never array)`)
  assert.ok(VALID_SINGLE_SCHEMA_TYPES.has(node.type as string), `${path}.type "${String(node.type)}" is invalid`)

  if (node.type === 'object') {
    const props = node.properties as Record<string, Record<string, unknown>> | undefined
    assert.ok(
      props && typeof props === 'object' && !Array.isArray(props),
      `${path} (type: 'object') must declare properties for Gemini/Codex compatibility`,
    )
    const propKeys = Object.keys(props)
    assert.ok(propKeys.length > 0, `${path}.properties must be non-empty for strict Gemini FunctionDeclaration`)

    if (Object.hasOwn(node, 'required')) {
      assert.ok(Array.isArray(node.required), `${path}.required must be an array`)
      for (const reqKey of node.required as string[]) {
        assert.ok(Object.hasOwn(props, reqKey), `${path}.required references undeclared property "${reqKey}"`)
      }
    }

    for (const [k, child] of Object.entries(props)) {
      assertGeminiAndDshCompatibleSchema(child, `${path}.properties.${k}`)
    }
  } else if (node.type === 'array' && Object.hasOwn(node, 'items')) {
    assertGeminiAndDshCompatibleSchema(node.items as Record<string, unknown>, `${path}.items`)
  }
}

test('all 6 exported tool parameter schemas conform to DSH subset, Gemini strict objects, and Codex tools', async () => {
  const prevDiag = process.env.SDD_M0_DIAGNOSTICS
  const prevDataDir = process.env.SDD_DATA_DIR
  const root = mkdtempSync(join(tmpdir(), 'sdd-schema-'))
  const dataDir = join(root, 'data')
  const wt = join(root, 'repo')
  mkdirSync(wt, { recursive: true })
  writeFileSync(join(wt, 'spec.md'), 'initial\n', 'utf8')

  delete process.env.SDD_M0_DIAGNOSTICS
  process.env.SDD_DATA_DIR = dataDir
  let cleanup: (() => void) | null = null

  try {
    const registeredTools: DshToolDefinition[] = []
    apply({
      commands: { register: () => () => {} },
      tools: {
        register(def) {
          registeredTools.push(def)
          return () => {}
        },
        guard: () => () => {},
      },
      effect(cb) {
        const d = cb()
        if (typeof d === 'function') cleanup = d
      },
    })

    assert.equal(registeredTools.length, 6)
    for (const tool of registeredTools) {
      assertGeminiAndDshCompatibleSchema(tool.parameters, `tool(${tool.name}).parameters`)
    }

    const proposeTool = registeredTools.find((t) => t.name === 'sdd_propose')!
    const execCtx = {
      callId: 'call-1',
      name: 'sdd_propose',
      arguments: {},
      agent: { id: 'a1', session: { id: 's1', header: { id: 's1', cwd: wt } } },
      signal: new AbortController().signal,
    }

    // 1. Standard afterText string proposal
    const draft1 = (await proposeTool.execute(
      {
        proposalId: 'SP-COMPAT-1',
        title: 'Add section',
        rationale: 'Keep spec updated',
        evidenceVersion: 'v1',
        changes: [{ path: 'spec.md', afterText: 'updated\n' }],
      },
      execCtx,
    )) as { ok: true; review: { proposalId: string; revision: number } }
    assert.equal(draft1.ok, true)
    assert.equal(draft1.review.proposalId, 'SP-COMPAT-1')
    assert.equal(draft1.review.revision, 1)

    // 2. Gemini/Codex deletion via delete: true
    const draftDel = (await proposeTool.execute(
      {
        proposalId: 'SP-COMPAT-1',
        rationale: 'Delete obsolete spec',
        evidenceVersion: 'v2',
        changes: [{ path: 'spec.md', delete: true }],
      },
      execCtx,
    )) as { ok: true; review: { revision: number; files: Array<{ op: string }> } }
    assert.equal(draftDel.ok, true)
    assert.equal(draftDel.review.revision, 2)
    assert.equal(draftDel.review.files[0]?.op, 'delete')

    // 3. Backward-compatible afterText: null
    const draftNull = (await proposeTool.execute(
      {
        proposalId: 'SP-COMPAT-1',
        rationale: 'Legacy null delete',
        evidenceVersion: 'v3',
        changes: [{ path: 'spec.md', afterText: null }],
      },
      execCtx,
    )) as { ok: true; review: { revision: number; files: Array<{ op: string }> } }
    assert.equal(draftNull.ok, true)
    assert.equal(draftNull.review.revision, 3)
    assert.equal(draftNull.review.files[0]?.op, 'delete')

    // 4. Rejects missing both afterText and delete: true
    const missingRes = (await proposeTool.execute(
      {
        rationale: 'Invalid',
        evidenceVersion: 'v4',
        changes: [{ path: 'spec.md' }],
      },
      execCtx,
    )) as { ok: boolean; error: string }
    assert.equal(missingRes.ok, false)
    assert.equal(missingRes.error, 'MISSING_CHANGE_CONTENT')

    // 5. Rejects conflicting afterText + delete: true
    const conflictRes = (await proposeTool.execute(
      {
        rationale: 'Conflict',
        evidenceVersion: 'v5',
        changes: [{ path: 'spec.md', afterText: 'abc', delete: true }],
      },
      execCtx,
    )) as { ok: boolean; error: string }
    assert.equal(conflictRes.ok, false)
    assert.equal(conflictRes.error, 'CONFLICTING_CHANGE')

    // 6. sdd_submit_audit accepts omitted authorization, null authorization, and object authorization
    const auditTool = registeredTools.find((t) => t.name === 'sdd_submit_audit')!
    const baseChange = {
      project: 'demo',
      worktree: 'main',
      baseline: 'b1',
      target: 't1',
      observedAt: '2026-06-01T00:00:00Z',
      path: 'src/app.ts',
      clause: 'C-01',
    }
    const omitAuth = (await auditTool.execute({ mode: 'hotfix', change: baseChange }, execCtx)) as { kind: string }
    assert.equal(omitAuth.kind, 'AMBIGUOUS')

    const nullAuth = (await auditTool.execute(
      { mode: 'hotfix', change: baseChange, authorization: null },
      execCtx,
    )) as { kind: string }
    assert.equal(nullAuth.kind, 'AMBIGUOUS')

    const withAuth = (await auditTool.execute(
      {
        mode: 'hotfix',
        change: baseChange,
        authorization: {
          id: 'AUTH-1',
          sourceType: 'review_decision',
          observedAt: '2026-06-01T00:00:00Z',
          role: 'maintainer',
          decision: 'approve new behavior',
          scope: 'C-01',
          effect: 'approve_new_behavior',
          validFrom: '2026-01-01T00:00:00Z',
          validUntil: '2026-12-31T23:59:59Z',
        },
      },
      execCtx,
    )) as { kind: string }
    assert.equal(withAuth.kind, 'DOC_LAG')
  } finally {
    ;(cleanup as (() => void) | null)?.()
    if (prevDiag === undefined) delete process.env.SDD_M0_DIAGNOSTICS
    else process.env.SDD_M0_DIAGNOSTICS = prevDiag
    if (prevDataDir === undefined) delete process.env.SDD_DATA_DIR
    else process.env.SDD_DATA_DIR = prevDataDir
    rmSync(root, { recursive: true, force: true })
  }
})

test('resolveRoleModel & RoleSettingsService co-exist with openai-codex and Gemini OAuth main-model routes', async () => {
  const codexParent = { provider: 'openai-codex', model: 'gpt-5.4', reasoningEffort: 'high' }
  const geminiParent = { provider: 'google-gemini-cli', model: 'gemini-2.5-pro', reasoningEffort: 'high' }
  const catalog = [
    { provider: 'openai-codex', model: 'gpt-5.4', hasCredential: true, supportedEfforts: ['low', 'medium', 'high'] },
    { provider: 'google-gemini-cli', model: 'gemini-2.5-pro', hasCredential: true, supportedEfforts: ['medium', 'high'] },
    { provider: 'google-gemini-cli', model: 'gemini-2.5-flash', hasCredential: true, supportedEfforts: ['low', 'medium'] },
  ]
  const policy = {
    allowedRoutes: catalog.map(({ provider, model }) => ({ provider, model })),
  }

  // 1. Codex parent: inherit passes through without override params
  const codexInherit = resolveRoleModel({
    role: 'drift',
    parentRoute: codexParent,
    sessionPolicy: policy,
    catalog,
  })
  assert.equal(codexInherit.ok, true)
  if (codexInherit.ok) {
    assert.equal(codexInherit.sourceLayer, 'inherit')
    assert.equal(codexInherit.omitOverrideParams, true)
    assert.deepEqual(codexInherit.spawnAgentOptions, {})
    assert.equal(codexInherit.crossProviderTransfer, false)
    assert.deepEqual(codexInherit.effective, codexParent)
  }

  // 2. Gemini parent: inherit passes through natively
  const geminiInherit = resolveRoleModel({
    role: 'spec',
    parentRoute: geminiParent,
    sessionPolicy: policy,
    catalog,
  })
  assert.equal(geminiInherit.ok, true)
  if (geminiInherit.ok) {
    assert.equal(geminiInherit.sourceLayer, 'inherit')
    assert.deepEqual(geminiInherit.effective, geminiParent)
  }

  // 3. Cross-provider override from Codex main model -> Gemini Flash (omitting effort clears incompatible Codex effort)
  const crossProvider = resolveRoleModel({
    role: 'drift',
    parentRoute: codexParent,
    sessionPolicy: policy,
    catalog,
    projectUserOverride: { provider: 'google-gemini-cli', model: 'gemini-2.5-flash' },
  })
  assert.equal(crossProvider.ok, true)
  if (crossProvider.ok) {
    assert.equal(crossProvider.crossProviderTransfer, true)
    assert.equal(crossProvider.effective.provider, 'google-gemini-cli')
    assert.equal(crossProvider.effective.model, 'gemini-2.5-flash')
    assert.equal(crossProvider.effective.reasoningEffort, undefined)
  }

  // 4. /sdd settings command stores & reloads Codex/Gemini overrides cleanly
  const root = mkdtempSync(join(tmpdir(), 'sdd-oauth-settings-'))
  const db = new StateDatabase(join(root, 'data'))
  try {
    let handler: ((inv: DshCommandInvocation) => DshCommandResult | Promise<DshCommandResult>) | null = null
    registerSddCommand(
      {
        commands: {
          register(def) {
            handler = def.handler
            return () => {}
          },
        },
      },
      () => db,
      new TrustedApprovalAdapter(),
    )
    const run = (rawInput: string) =>
      handler!({
        commandId: 'cmd-oauth',
        agent: { id: 'root-oauth', session: { id: 'root-oauth', header: { id: 'root-oauth', cwd: root } } },
        rawInput,
        attachments: [],
        signal: new AbortController().signal,
      })

    const setRes = await run('settings set project drift google-gemini-cli gemini-2.5-pro high')
    assert.equal(setRes.kind, 'success')
    const settings = new RoleSettingsService(db).getEffectiveOverrides(root, 'drift')
    assert.deepEqual(settings.projectUserOverride, {
      mode: 'explicit',
      provider: 'google-gemini-cli',
      model: 'gemini-2.5-pro',
      reasoningEffort: 'high',
    })
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('package.json & cordis.patch.yml declare release DSH range without LLM/provider overrides', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as {
    name: string
    version: string
    exports?: Record<string, string>
    engines: { node?: string; dsh?: string }
    dependencies?: Record<string, string>
    dsh?: {
      manifestVersion?: number
      bundle?: { patch?: string }
      client?: { platform?: string; inject?: string[] }
    }
  }
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

  assert.equal(manifest.name, 'spec-dev-drift')
  assert.equal(manifest.version, '0.2.1')
  assert.equal(manifest.exports?.['./client'], './dist/client/client.js')
  assert.equal(manifest.engines.dsh, '>=0.2.2-rc.3 <1.0.0')
  assert.equal(manifest.dsh?.manifestVersion, 1)
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh?.client?.platform, 'web')
  assert.equal(manifest.dependencies, undefined)

  for (const forbidden of [
    '@deepseek-ai/dsh-llm',
    '@deepseek-ai/dsh-agent-default-model',
    '@deepseek-ai/dsh-credentials',
    '@deepseek-ai/dsh-authorization',
    'dsh-llm-pi-ai',
    'deepseek-official',
    'openai-codex',
  ]) {
    assert.equal(patch.includes(forbidden), false, `cordis.patch.yml must not configure or override ${forbidden}`)
  }
})
