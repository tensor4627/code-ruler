import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { DshCommandDefinition, DshSkillProvider, DshToolDefinition } from '../src/host/dsh-types.ts'
import { apply, inject, name } from '../src/host/index.ts'

test('host exports match cordis.patch.yml, registers /sdd + skills + non-authorizing tools, and gates sdd-m0-store', async () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as { name: string; dsh: { bundle: { patch: string } }; exports: Record<string, string> }
  const patch = readFileSync(new URL(`../${manifest.dsh.bundle.patch}`, import.meta.url), 'utf8')

  assert.equal(name, 'spec-dev-drift-host')
  assert.deepEqual(inject, ['commands'])
  assert.ok(patch.includes(`id: ${name}`))
  assert.ok(patch.includes(`name: ${manifest.name}`))
  assert.ok(patch.includes('inject: [commands]'))
  assert.ok(patch.includes('id: preset-sdd-drift'))
  assert.ok(patch.includes('id: sdd-drift-readonly'))
  assert.ok(patch.includes('spec-dev-drift/drift-guard'))
  assert.equal(manifest.exports['./drift-guard'], './dist/roles/drift-guard.js')

  const prevDiag = process.env.SDD_M0_DIAGNOSTICS
  const prevDataDir = process.env.SDD_DATA_DIR
  const tempData = mkdtempSync(join(tmpdir(), 'sdd-host-'))

  try {
    // 1. Default mode: registers /sdd only (no M0 diagnostic command), plus skills & tools when present
    delete process.env.SDD_M0_DIAGNOSTICS
    const defaultCommands: DshCommandDefinition[] = []
    const registeredTools: DshToolDefinition[] = []
    let registeredSkillProvider: DshSkillProvider | null = null

    apply({
      commands: {
        register(def) {
          defaultCommands.push(def)
          return () => {}
        },
      },
      skills: {
        registerProvider(factory) {
          registeredSkillProvider = factory()
          return () => {}
        },
      },
      tools: {
        register(def) {
          registeredTools.push(def)
          return () => {}
        },
        guard: () => () => {},
      },
    })

    assert.deepEqual(
      defaultCommands.map((c) => c.name),
      ['sdd'],
    )
    assert.ok(registeredSkillProvider)
    const toolNames = registeredTools.map((t) => t.name)
    assert.deepEqual(toolNames, [
      'sdd_review_markers',
      'sdd_status',
      'sdd_propose',
      'sdd_request_review',
      'sdd_record_case',
      'sdd_query_cases',
      'sdd_submit_audit',
    ])
    // Model tools must NEVER expose authorization or applyApproved
    assert.equal(toolNames.includes('sdd_decide'), false)
    assert.equal(toolNames.includes('sdd_apply'), false)

    // 2. Diagnostic mode: registers sdd + sdd-m0-store, rejects unknown subcommands, runs selftest & status
    process.env.SDD_M0_DIAGNOSTICS = '1'
    process.env.SDD_DATA_DIR = tempData
    const diagCommands: DshCommandDefinition[] = []
    let disposeHost: (() => void) | null = null
    apply({
      commands: {
        register(def) {
          diagCommands.push(def)
          return () => {}
        },
      },
      effect(cb) {
        const d = cb()
        if (typeof d === 'function') {
          disposeHost = d
        }
      },
    })
    assert.deepEqual(
      diagCommands.map((c) => c.name),
      ['sdd', 'sdd-m0-store'],
    )
    assert.ok(disposeHost)

    const diagCmd = diagCommands.find((c) => c.name === 'sdd-m0-store')!
    const fakeInvocation = (rawInput: string) => ({
      commandId: 'cmd-test',
      agent: {},
      rawInput,
      attachments: [],
      signal: new AbortController().signal,
    })

    const badEmpty = await diagCmd.handler(fakeInvocation(''))
    assert.equal(badEmpty.kind, 'error')
    const badArg = await diagCmd.handler(fakeInvocation(' ../etc/passwd'))
    assert.equal(badArg.kind, 'error')

    const selfRes = await diagCmd.handler(fakeInvocation(' selftest'))
    assert.equal(selfRes.kind, 'success')
    const parsedSelf = JSON.parse(selfRes.text!) as { status: string; conflictRejected: boolean; reopenedState: string }
    assert.equal(parsedSelf.status, 'passed')
    assert.equal(parsedSelf.conflictRejected, true)
    assert.equal(parsedSelf.reopenedState, 'applied')

    const statusRes = await diagCmd.handler(fakeInvocation('status'))
    assert.equal(statusRes.kind, 'success')
    const parsedStatus = JSON.parse(statusRes.text!) as { journalMode: string; counts: { appliedOps: number } }
    assert.equal(parsedStatus.journalMode, 'wal')
    assert.equal(parsedStatus.counts.appliedOps, 1)

    ;(disposeHost as () => void)()
  } finally {
    if (prevDiag === undefined) delete process.env.SDD_M0_DIAGNOSTICS
    else process.env.SDD_M0_DIAGNOSTICS = prevDiag
    if (prevDataDir === undefined) delete process.env.SDD_DATA_DIR
    else process.env.SDD_DATA_DIR = prevDataDir
    rmSync(tempData, { recursive: true, force: true })
  }
})

test('apply(ctx) never touches uninjected Cordis service getters directly and resolves via ctx.get/ctx.inject', async () => {
  const prevDiag = process.env.SDD_M0_DIAGNOSTICS
  const prevDataDir = process.env.SDD_DATA_DIR
  const tempData = mkdtempSync(join(tmpdir(), 'sdd-host-strict-'))
  delete process.env.SDD_M0_DIAGNOSTICS
  process.env.SDD_DATA_DIR = tempData
  let dispose: (() => void) | undefined

  try {
    const commandsRegistered: DshCommandDefinition[] = []
    const toolsRegistered: DshToolDefinition[] = []
    let skillProviderRegistered: DshSkillProvider | null = null

    const strictCtx = {
      effect(register: () => () => void) {
        dispose = register()
      },
      commands: {
        register(def: DshCommandDefinition) {
          commandsRegistered.push(def)
          return () => {}
        },
      },
      get(serviceName: string) {
        if (serviceName === 'userQuestions') return undefined
        return undefined
      },
      inject(deps: readonly string[], cb: (c: never) => void) {
        if (deps.includes('skills')) {
          cb({
            skills: {
              registerProvider(factory: () => DshSkillProvider) {
                skillProviderRegistered = factory()
                return () => {}
              },
            },
          } as never)
        }
        if (deps.includes('tools')) {
          const toolsSvc = {
            register(def: DshToolDefinition) {
              toolsRegistered.push(def)
              return () => {}
            },
            guard: () => () => {},
          }
          cb({
            get(k: string) {
              return k === 'tools' ? toolsSvc : undefined
            },
          } as never)
        }
      },
      get skills(): never {
        throw new Error('cannot get property "skills" without inject')
      },
      get tools(): never {
        throw new Error('cannot get property "tools" without inject')
      },
      get userQuestions(): never {
        throw new Error('cannot get property "userQuestions" without inject')
      },
    }

    apply(strictCtx as never)

    assert.deepEqual(
      commandsRegistered.map((c) => c.name),
      ['sdd'],
    )
    assert.ok(skillProviderRegistered)
    assert.equal(toolsRegistered.length, 7)

    // Calling /sdd review approve without userQuestions fails closed without throwing uninjected getter error
    const sddCmd = commandsRegistered[0]
    const res = await sddCmd.handler({
      commandId: 'cmd-strict',
      agent: { id: 'root-1', session: { id: 'root-1', header: { id: 'root-1', cwd: process.cwd() } } },
      rawInput: 'review approve SP-MISSING@1 12345678',
      attachments: [],
      signal: new AbortController().signal,
    })
    assert.equal(res.kind, 'error')
    assert.ok(res.text?.includes('NO_PROVIDER'))
  } finally {
    dispose?.()
    if (prevDiag === undefined) delete process.env.SDD_M0_DIAGNOSTICS
    else process.env.SDD_M0_DIAGNOSTICS = prevDiag
    if (prevDataDir === undefined) delete process.env.SDD_DATA_DIR
    else process.env.SDD_DATA_DIR = prevDataDir
    rmSync(tempData, { recursive: true, force: true })
  }
})
