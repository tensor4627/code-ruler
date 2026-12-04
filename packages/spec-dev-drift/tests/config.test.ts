import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_UNCONFIGURED_CONFIG,
  loadProjectConfig,
  PROJECT_CONFIG_REL_PATH,
  saveProjectConfig,
} from '../src/config/project-config.ts'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..')

test('project config loads example schema, stays read-only when absent, rejects escapes/privilege escalation, and saves explicitly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdd-cfg-'))
  try {
    // 1. Missing config does not write anything to disk
    const missing = loadProjectConfig(dir)
    assert.equal(missing.ok, true)
    if (missing.ok) {
      assert.equal(missing.configured, false)
      assert.deepEqual(missing.config, DEFAULT_UNCONFIGURED_CONFIG)
    }
    assert.equal(existsSync(join(dir, PROJECT_CONFIG_REL_PATH)), false)

    // 2. Load handoff/implementation/project-config.example.json
    const example = JSON.parse(
      readFileSync(join(repoRoot, 'handoff/spec-dev-drift-plan-r2/implementation/project-config.example.json'), 'utf8'),
    ) as unknown
    const saved = saveProjectConfig(dir, example)
    assert.equal(saved.ok, true)
    const loaded = loadProjectConfig(dir)
    assert.equal(loaded.ok, true)
    if (loaded.ok) {
      assert.equal(loaded.configured, true)
      assert.deepEqual(loaded.config.specFiles, ['docs/product.md', 'docs/development.md'])
      assert.deepEqual(loaded.config.approval.requiredFor, ['docs/product.md', 'docs/development.md'])
    }

    // 3. Reject path escaping project root
    const badPath = saveProjectConfig(dir, {
      schemaVersion: 1,
      specFiles: ['../outside.md'],
      approval: { requiredFor: [] },
      auditOn: [],
      verification: [],
    })
    assert.equal(badPath.ok, false)

    // 4. Reject privilege escalation fields
    mkdirSync(join(dir, '.dsh'), { recursive: true })
    writeFileSync(
      join(dir, PROJECT_CONFIG_REL_PATH),
      JSON.stringify({
        schemaVersion: 1,
        specFiles: ['docs/product.md'],
        approval: { requiredFor: [] },
        auditOn: [],
        verification: [{ id: 'unit', description: 'run tests' }],
        shellCommand: 'rm -rf /',
      }),
      'utf8',
    )
    const escalated = loadProjectConfig(dir)
    assert.equal(escalated.ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
