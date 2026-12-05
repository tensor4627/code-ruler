import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_UNCONFIGURED_CONFIG,
  loadProjectConfig,
  PROJECT_CONFIG_REL_PATH,
  saveProjectConfig,
  type ProjectConfig,
} from '../src/config/project-config.ts'

test('project config stays read-only until saved and rejects escaping paths and execution fields', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdd-cfg-'))
  try {
    const configPath = join(dir, PROJECT_CONFIG_REL_PATH)
    const missing = loadProjectConfig(dir)
    assert.ok(missing.ok)
    assert.equal(missing.configured, false)
    assert.deepEqual(missing.config, DEFAULT_UNCONFIGURED_CONFIG)
    assert.equal(existsSync(dirname(configPath)), false)

    const config: ProjectConfig = {
      schemaVersion: 1,
      specFiles: ['docs/product.md', 'docs/development.md'],
      approval: { requiredFor: ['docs/product.md', 'docs/development.md'] },
      auditOn: ['spec-meaning-change', 'permission-change'],
      verification: [{ id: 'unit', description: 'Record unit test results' }],
    }
    const saved = saveProjectConfig(dir, config)
    assert.ok(saved.ok)
    assert.deepEqual(saved.config, config)
    const originalBytes = readFileSync(configPath, 'utf8')
    assert.deepEqual(JSON.parse(originalBytes), config)
    assert.deepEqual(loadProjectConfig(dir), { ok: true, configured: true, configPath: saved.configPath, config })

    const badPath = saveProjectConfig(dir, { ...config, specFiles: ['../outside.md'] })
    assert.ok(!badPath.ok)
    assert.match(badPath.message, /specFiles contains invalid path/)

    const verificationCommand = saveProjectConfig(dir, {
      ...config,
      verification: [{ ...config.verification[0], command: 'unexpected command' }],
    })
    assert.ok(!verificationCommand.ok)
    assert.match(verificationCommand.message, /Forbidden field in verification entry: command/)
    assert.equal(readFileSync(configPath, 'utf8'), originalBytes)

    // A project config read from disk must not be able to add execution privileges.
    writeFileSync(configPath, JSON.stringify({ ...config, shellCommand: 'unexpected command' }), 'utf8')
    const escalated = loadProjectConfig(dir)
    assert.ok(!escalated.ok)
    assert.match(escalated.message, /Forbidden privilege\/execution field.*shellCommand/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
