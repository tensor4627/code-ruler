import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, inject } from './host.mjs'
import { checkMemorySqlite } from './probe.mjs'

const passed = { probe: 'sdd-m0', sqlite: 'memory-roundtrip', status: 'passed' }

test('the host registers one command; only explicit invocation runs its check', async () => {
  const commands = []
  apply({ commands: { register(definition) { commands.push(definition) } } })
  assert.deepEqual(inject, ['commands'])
  assert.equal(commands.length, 1)
  assert.equal(commands[0].name, 'sdd-m0-probe')
  assert.equal((await commands[0].handler({ rawInput: ' /extra' })).kind, 'error')
  const result = await commands[0].handler({ rawInput: '' })
  assert.equal(result.kind, 'success')
  assert.deepEqual(JSON.parse(result.text), passed)
})

test('the standalone probe uses a fresh in-memory database each time', async () => {
  assert.deepEqual(await checkMemorySqlite(), passed)
  assert.deepEqual(await checkMemorySqlite(), passed)
})

test('the bundle pins the target DSH and exposes an ESM entry', async () => {
  const manifest = JSON.parse(await readFile(new URL('./package.json', import.meta.url)))
  assert.equal(manifest.engines.dsh, '0.2.2-rc.3')
  assert.equal(manifest.type, 'module')
  const patch = await readFile(new URL(manifest.dsh.bundle.patch, import.meta.url), 'utf8')
  assert.ok(patch.includes('name: ' + manifest.name))
  assert.ok(patch.includes('inject: [commands]'))
})
