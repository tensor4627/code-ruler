import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { RoleSettingsService } from '../src/config/role-settings.ts'
import { registerSddCommand } from '../src/host/commands.ts'
import type { DshCommandInvocation, DshCommandResult, DshPluginContext } from '../src/host/dsh-types.ts'
import { TrustedApprovalAdapter } from '../src/host/trusted-approval.ts'
import { resolveRoleModel } from '../src/roles/model-policy.ts'
import { StateDatabase } from '../src/storage/db.ts'

test('RoleSettingsService persists profile & project role overrides across DB reopen and /sdd settings|cases|recover|help work cleanly', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-settings-'))
  const dataDir = join(root, 'data')
  const wt = join(root, 'repo')
  mkdirSync(wt, { recursive: true })

  let db = new StateDatabase(dataDir)
  try {
    let commandHandler: ((inv: DshCommandInvocation) => DshCommandResult | Promise<DshCommandResult>) | null = null
    const ctx: DshPluginContext = {
      commands: {
        register(def) {
          commandHandler = def.handler
          return () => {}
        },
      },
    }
    registerSddCommand(ctx, () => db, new TrustedApprovalAdapter())
    const runCmd = (rawInput: string) =>
      commandHandler!({
        commandId: 'cmd-set',
        agent: { id: 'root-1', session: { id: 'root-1', header: { id: 'root-1', cwd: wt } } },
        rawInput,
        attachments: [],
        signal: new AbortController().signal,
      })

    // Help & config & route
    const helpRes = await runCmd('help')
    assert.equal(helpRes.kind, 'success')
    assert.ok(helpRes.text?.includes('/sdd settings'))

    // Set profile-level drift model, then override project-level back to inherit
    const setProf = await runCmd('settings set profile drift deepseek-official deepseek-reasoner high')
    assert.equal(setProf.kind, 'success')
    const setProjInherit = await runCmd('settings set project drift inherit')
    assert.equal(setProjInherit.kind, 'success')

    // Reopen DB and verify settings persisted
    db.close()
    db = new StateDatabase(dataDir)
    const reloadedSettings = new RoleSettingsService(db)
    const overrides = reloadedSettings.getEffectiveOverrides(wt, 'drift')
    assert.equal(overrides.profileUserOverride?.model, 'deepseek-reasoner')
    assert.equal(overrides.projectUserOverride?.mode, 'inherit')

    const parent = { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'medium' }
    const resolved = resolveRoleModel({
      role: 'drift',
      parentRoute: parent,
      sessionPolicy: {
        allowedRoutes: [
          { provider: 'deepseek-official', model: 'deepseek-chat' },
          { provider: 'deepseek-official', model: 'deepseek-reasoner' },
        ],
      },
      ...overrides,
    })
    assert.equal(resolved.ok, true)
    if (resolved.ok) {
      assert.equal(resolved.sourceLayer, 'inherit')
      assert.deepEqual(resolved.effective, parent)
    }

    // Clear project inherit -> profile explicit takes effect
    const clearedProj = await runCmd('settings clear project drift')
    assert.equal(clearedProj.kind, 'success')
    const overridesAfterClear = reloadedSettings.getEffectiveOverrides(wt, 'drift')
    const resolved2 = resolveRoleModel({
      role: 'drift',
      parentRoute: parent,
      sessionPolicy: {
        allowedRoutes: [
          { provider: 'deepseek-official', model: 'deepseek-chat' },
          { provider: 'deepseek-official', model: 'deepseek-reasoner' },
        ],
      },
      ...overridesAfterClear,
    })
    assert.equal(resolved2.ok, true)
    if (resolved2.ok) {
      assert.equal(resolved2.sourceLayer, 'profile')
      assert.equal(resolved2.effective.model, 'deepseek-reasoner')
      assert.equal(resolved2.effective.reasoningEffort, 'high')
    }

    // Cases & recover subcommands return valid JSON responses
    const casesRes = await runCmd('cases OBSERVING')
    assert.equal(casesRes.kind, 'success')
    assert.deepEqual(JSON.parse(casesRes.text!).cases, [])

    const recRes = await runCmd('recover')
    assert.equal(recRes.kind, 'success')
    assert.equal(JSON.parse(recRes.text!).recoveredCount, 0)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
