import assert from 'node:assert/strict'
import test from 'node:test'
import { scanArchiveEntries, scanContentForHygiene } from '../../../tools/hygiene-check.mjs'

test('hygiene scanner catches synthetic API keys, private keys, user home paths, and forbidden archive entries while passing clean payloads', () => {
  const synthSk = ['sk', 'projTestToken9876543210'].join('-')
  const synthGhp = ['ghp', '1234567890abcdef1234567890'].join('_')
  const synthWinHome = ['C:', 'Users', 'alice', '.dsh', 'state.sqlite'].join('\\')
  const synthPosixHome = ['', 'Users', 'alice', 'workspace'].join('/')
  const synthPem = '-----BEGIN RSA PRIVATE KEY-----'

  const dirty = [
    `token=${synthSk}`,
    `github=${synthGhp}`,
    `path=${synthWinHome}`,
    `mac=${synthPosixHome}`,
    synthPem,
  ].join('\n')

  const findings = scanContentForHygiene('sample.txt', dirty)
  const codes = new Set(findings.map((f) => f.code))
  assert.ok(codes.has('SECRET_SK_TOKEN'))
  assert.ok(codes.has('SECRET_GHP_TOKEN'))
  assert.ok(codes.has('ABS_USER_HOME_WIN'))
  assert.ok(codes.has('ABS_USER_HOME_POSIX'))
  assert.ok(codes.has('SECRET_PRIVATE_KEY'))

  const clean = scanContentForHygiene('clean.md', '# Spec\nRelative path: docs/product.md\nDigest prefix: abcdef12\n')
  assert.deepEqual(clean, [])

  const badEntries = scanArchiveEntries([
    'package/dist/host/index.js',
    'package/tests/proposals.test.ts',
    'package/.credentials.yaml',
    'package/data/state.sqlite',
    'package/data/state.sqlite.bak-123',
  ])
  assert.deepEqual(
    badEntries.map((e) => e.code),
    ['ARCHIVE_TESTS_DIR', 'ARCHIVE_CREDENTIALS', 'ARCHIVE_SQLITE', 'ARCHIVE_BACKUP'],
  )
})
