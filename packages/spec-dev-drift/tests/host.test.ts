import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { DshCommandDefinition } from '../src/host/dsh-types.ts'
import { apply, inject, name } from '../src/host/index.ts'

test('host exports match cordis.patch.yml and commands are gated by SDD_M0_DIAGNOSTICS=1', async () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as { name: string; dsh: { bundle: { patch: string } } }
  const patch = readFileSync(new URL(`../${manifest.dsh.bundle.patch}`, import.meta.url), 'utf8')

  assert.equal(name, 'spec-dev-drift-host')
  assert.deepEqual(inject, ['commands'])
  assert.ok(patch.includes(`id: ${name}`))
  assert.ok(patch.includes(`name: ${manifest.name}`))
  assert.ok(patch.includes('inject: [commands]'))

  const prevDiag = process.env.SDD_M0_DIAGNOSTICS
  const prevDataDir = process.env.SDD_DATA_DIR
  const tempData = mkdtempSync(join(tmpdir(), 'sdd-host-'))

  try {
    // 1. Default mode: no M0 diagnostic command registered
    delete process.env.SDD_M0_DIAGNOSTICS
    const defaultCommands: DshCommandDefinition[] = []
    apply({
      commands: {
        register(def) {
          defaultCommands.push(def)
          return () => {}
        },
      },
    })
    assert.equal(defaultCommands.length, 0)

    // 2. Diagnostic mode: registers sdd-m0-store, rejects unknown subcommands, runs selftest & status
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
    assert.equal(diagCommands.length, 1)
    assert.equal(diagCommands[0].name, 'sdd-m0-store')
    assert.ok(disposeHost)

    const fakeInvocation = (rawInput: string) => ({
      commandId: 'cmd-test',
      agent: {},
      rawInput,
      attachments: [],
      signal: new AbortController().signal,
    })

    const badEmpty = await diagCommands[0].handler(fakeInvocation(''))
    assert.equal(badEmpty.kind, 'error')
    const badArg = await diagCommands[0].handler(fakeInvocation(' ../etc/passwd'))
    assert.equal(badArg.kind, 'error')

    const selfRes = await diagCommands[0].handler(fakeInvocation(' selftest'))
    assert.equal(selfRes.kind, 'success')
    const parsedSelf = JSON.parse(selfRes.text!) as { status: string; conflictRejected: boolean; reopenedState: string }
    assert.equal(parsedSelf.status, 'passed')
    assert.equal(parsedSelf.conflictRejected, true)
    assert.equal(parsedSelf.reopenedState, 'applied')

    const statusRes = await diagCommands[0].handler(fakeInvocation('status'))
    assert.equal(statusRes.kind, 'success')
    const parsedStatus = JSON.parse(statusRes.text!) as { journalMode: string; counts: { appliedOps: number } }
    assert.equal(parsedStatus.journalMode, 'wal')
    assert.equal(parsedStatus.counts.appliedOps, 1)

    // Dispose closes the SQLite handle so tempDir can be removed cleanly on Windows
    ;(disposeHost as () => void)()
  } finally {
    if (prevDiag === undefined) delete process.env.SDD_M0_DIAGNOSTICS
    else process.env.SDD_M0_DIAGNOSTICS = prevDiag
    if (prevDataDir === undefined) delete process.env.SDD_DATA_DIR
    else process.env.SDD_DATA_DIR = prevDataDir
    rmSync(tempData, { recursive: true, force: true })
  }
})
