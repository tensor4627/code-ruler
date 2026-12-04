import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DEFAULT_UNCONFIGURED_CONFIG } from '../src/config/project-config.ts'
import type { DshToolExecution, DshToolGuard } from '../src/host/dsh-types.ts'
import { apply as applyDriftGuard, DRIFT_ALLOWED_TOOLS, DRIFT_READONLY_DENIED_CODE, evaluateDriftToolGuard } from '../src/roles/drift-guard.ts'
import { resolveRoleModel } from '../src/roles/model-policy.ts'
import { HandoffService, routeTask } from '../src/roles/router.ts'
import { createBundledSkillProvider } from '../src/roles/skill-provider.ts'
import { StateDatabase } from '../src/storage/db.ts'

test('bundled skill provider exposes sdd-spec, sdd-dev, sdd-drift without machine paths', async () => {
  const provider = createBundledSkillProvider()
  assert.equal(provider.name, 'spec-dev-drift')
  const list = await provider.list()
  assert.deepEqual(
    list.map((c) => c.name),
    ['sdd-spec', 'sdd-dev', 'sdd-drift'],
  )
  for (const candidate of list) {
    assert.equal(candidate.source, 'bundled')
    assert.equal(candidate.rank, 600)
    const def = await provider.get(candidate)
    assert.ok(def.content.includes('GOVERNANCE.md'))
    assert.ok(!def.content.includes('C:\\Users\\'))
    assert.ok(!def.content.includes('D:\\data\\'))
  }
})

test('resolveRoleModel enforces 4-layer precedence, clears effort on model switch, and isolates errors from parent', () => {
  const parent = { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'medium' }
  const catalog = [
    { provider: 'deepseek-official', model: 'deepseek-chat', hasCredential: true, supportedEfforts: ['low', 'medium', 'high'] },
    { provider: 'deepseek-official', model: 'deepseek-reasoner', hasCredential: true, supportedEfforts: ['high'] },
    { provider: 'other-provider', model: 'other-model', hasCredential: false, supportedEfforts: ['low'] },
  ]
  const policy = {
    allowedRoutes: [
      { provider: 'deepseek-official', model: 'deepseek-chat' },
      { provider: 'deepseek-official', model: 'deepseek-reasoner' },
    ],
  }

  // 1. Default inherits parent and omits override params
  const inh = resolveRoleModel({ role: 'dev', parentRoute: parent, sessionPolicy: policy, catalog })
  assert.equal(inh.ok, true)
  if (inh.ok) {
    assert.equal(inh.sourceLayer, 'inherit')
    assert.equal(inh.omitOverrideParams, true)
    assert.deepEqual(inh.spawnAgentOptions, {})
    assert.deepEqual(inh.effective, parent)
  }

  // 2. Profile < Project < Explicit precedence + switching model without effort clears inherited effort
  const projWin = resolveRoleModel({
    role: 'drift',
    parentRoute: parent,
    sessionPolicy: policy,
    catalog,
    profileUserOverride: { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'low' },
    projectUserOverride: { provider: 'deepseek-official', model: 'deepseek-reasoner' },
  })
  assert.equal(projWin.ok, true)
  if (projWin.ok) {
    assert.equal(projWin.sourceLayer, 'project')
    assert.equal(projWin.effective.model, 'deepseek-reasoner')
    assert.equal(projWin.effective.reasoningEffort, undefined)
  }

  const expWin = resolveRoleModel({
    role: 'drift',
    parentRoute: parent,
    sessionPolicy: policy,
    catalog,
    projectUserOverride: { provider: 'deepseek-official', model: 'deepseek-chat' },
    explicit: { provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'high' },
  })
  assert.equal(expWin.ok, true)
  if (expWin.ok) {
    assert.equal(expWin.sourceLayer, 'explicit')
    assert.equal(expWin.effective.reasoningEffort, 'high')
  }

  // 3. Effort-only override resolves parent route + sends complete route
  const effortOnly = resolveRoleModel({
    role: 'spec',
    parentRoute: parent,
    sessionPolicy: policy,
    catalog,
    explicit: { reasoningEffort: 'high' },
  })
  assert.equal(effortOnly.ok, true)
  if (effortOnly.ok) {
    assert.deepEqual(effortOnly.effective, {
      provider: 'deepseek-official',
      model: 'deepseek-chat',
      reasoningEffort: 'high',
    })
  }

  // 4. Unauthorized route fails at role level with actionable fix
  const denied = resolveRoleModel({
    role: 'drift',
    parentRoute: parent,
    sessionPolicy: policy,
    catalog,
    explicit: { provider: 'other-provider', model: 'other-model' },
  })
  assert.equal(denied.ok, false)
  if (!denied.ok) {
    assert.equal(denied.code, 'ROUTE_NOT_ALLOWED_FOR_SESSION')
    assert.ok(denied.suggestedFixes.includes('inherit_parent_once'))
  }

  // 5. Missing credential or unsupported reasoningEffort
  const noCred = resolveRoleModel({
    role: 'drift',
    parentRoute: parent,
    sessionPolicy: { allowedRoutes: [...policy.allowedRoutes, { provider: 'other-provider', model: 'other-model' }] },
    catalog,
    explicit: { provider: 'other-provider', model: 'other-model' },
  })
  assert.equal(noCred.ok, false)
  if (!noCred.ok) assert.equal(noCred.code, 'MISSING_CREDENTIAL')

  const badEffort = resolveRoleModel({
    role: 'drift',
    parentRoute: parent,
    sessionPolicy: policy,
    catalog,
    explicit: { provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'low' },
  })
  assert.equal(badEffort.ok, false)
  if (!badEffort.ok) assert.equal(badEffort.code, 'UNSUPPORTED_REASONING_EFFORT')
})

test('routeTask sends bugfixes to Dev only and isolates handoffs by project/worktree', () => {
  const bugRoute = routeTask({ taskKind: 'bugfix', projectConfig: DEFAULT_UNCONFIGURED_CONFIG })
  assert.deepEqual(bugRoute.roles, ['dev'])
  assert.equal(bugRoute.requiresProposalApproval, false)

  const specRoute = routeTask({
    taskKind: 'spec_change',
    specMeaningOrScopeChange: true,
    projectConfig: DEFAULT_UNCONFIGURED_CONFIG,
  })
  assert.deepEqual(specRoute.roles, ['spec', 'drift', 'dev'])
  assert.equal(specRoute.requireDriftAudit, true)

  const dir = mkdtempSync(join(tmpdir(), 'sdd-handoff-'))
  const db = new StateDatabase(join(dir, 'data'))
  try {
    const handoffs = new HandoffService(db)
    handoffs.createHandoff({
      projectRoot: join(dir, 'projA'),
      worktreeRoot: join(dir, 'projA'),
      fromRole: 'spec',
      toRole: 'dev',
      payload: {
        taskId: 'T-1',
        scope: 'export-flow',
        baseline: 'b1',
        target: 't1',
        clauses: ['E-01'],
        ownedFiles: ['src/export-flow.mjs'],
        authorizations: [],
        verificationResults: [],
        openQuestions: [],
      },
    })
    assert.equal(handoffs.listHandoffs({ projectRoot: join(dir, 'projA'), worktreeRoot: join(dir, 'projA') }).length, 1)
    assert.equal(handoffs.listHandoffs({ projectRoot: join(dir, 'projB'), worktreeRoot: join(dir, 'projB') }).length, 0)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('drift-guard blocks write/edit/bash/pwsh/subagent/mcp tools and allows readonly tools', () => {
  let registeredGuard: DshToolGuard | null = null
  let restrictedDeny: readonly string[] | undefined

  applyDriftGuard({
    commands: { register: () => () => {} },
    tools: {
      register: () => () => {},
      guard(g) {
        registeredGuard = g
        return () => {}
      },
      schemas() {
        return [
          { name: 'read' },
          { name: 'write' },
          { name: 'edit' },
          { name: 'bash' },
          { name: 'sdd_propose' },
          { name: 'sdd_query_cases' },
        ]
      },
      restrict(filter) {
        restrictedDeny = filter.deny
        return () => {}
      },
    },
  })

  assert.ok(registeredGuard)
  assert.deepEqual(restrictedDeny, ['write', 'edit', 'bash', 'sdd_propose'])

  const makeExec = (toolName: string): DshToolExecution => ({
    callId: 'call-1',
    name: toolName,
    arguments: {},
    signal: new AbortController().signal,
  })

  for (const allowed of DRIFT_ALLOWED_TOOLS) {
    assert.equal(evaluateDriftToolGuard(makeExec(allowed)), undefined, `Should allow ${allowed}`)
  }

  for (const blocked of ['write', 'edit', 'apply_patch', 'bash', 'pwsh', 'subagent', 'subagent_fork', 'run_code', 'mcp_git_push', 'sdd_propose']) {
    const denial = (registeredGuard as DshToolGuard)(makeExec(blocked))
    assert.ok(denial && typeof denial === 'object', `Should block ${blocked}`)
    if (typeof denial === 'object') {
      assert.equal(denial.info?.code, DRIFT_READONLY_DENIED_CODE)
    }
  }
})
