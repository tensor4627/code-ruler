import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { scanArchiveEntries } from '../../../tools/hygiene-check.mjs'
import { ArchiveService } from '../src/archives/service.ts'
import { computePathId, normalizeCanonicalPath } from '../src/core/digest.ts'
import { normalizeWorktreeRelativePath } from '../src/proposals/snapshot.ts'
import { StateDatabase } from '../src/storage/db.ts'

test('macOS compat: Unicode NFD and NFC paths normalize identically for digest and worktree paths', () => {
  // 'café' in NFC vs NFD (macOS APFS/HFS+ can return NFD from readdir/realpath)
  const nfc = 'docs/caf\u00e9-spec.md'
  const nfd = 'docs/cafe\u0301-spec.md'
  assert.notEqual(nfc, nfd)

  const resNfc = normalizeWorktreeRelativePath(nfc)
  const resNfd = normalizeWorktreeRelativePath(nfd)
  assert.equal(resNfc.ok, true)
  assert.equal(resNfd.ok, true)
  if (resNfc.ok && resNfd.ok) {
    assert.equal(resNfc.relPath, resNfd.relPath)
  }

  const root = mkdtempSync(join(tmpdir(), 'sdd-mac-unicode-'))
  try {
    const pNfc = join(root, 'caf\u00e9-repo')
    const pNfd = join(root, 'cafe\u0301-repo')
    assert.equal(normalizeCanonicalPath(pNfc), normalizeCanonicalPath(pNfd))
    assert.equal(computePathId(pNfc), computePathId(pNfd))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('macOS compat: /tmp and /private/tmp canonicalize to the same projectId on darwin', () => {
  if (process.platform !== 'darwin') return
  const suffix = `sdd-mac-tmp-${Date.now()}`
  assert.equal(
    normalizeCanonicalPath(`/tmp/${suffix}`),
    normalizeCanonicalPath(`/private/tmp/${suffix}`),
  )
  assert.equal(
    computePathId(`/tmp/${suffix}`),
    computePathId(`/private/tmp/${suffix}`),
  )
})

test('macOS compat: archive discovery ignores .DS_Store and AppleDouble ._* files, and hygiene scanner flags them in tarballs', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-mac-archive-'))
  const wt = join(root, 'wt')
  const dataDir = join(root, 'data')
  mkdirSync(join(wt, 'specs'), { recursive: true })
  writeFileSync(join(wt, 'specs/software-spec.md'), '# Software Spec\n', 'utf8')
  writeFileSync(join(wt, 'specs/.DS_Store'), 'junk', 'utf8')
  writeFileSync(join(wt, 'specs/._software-spec.md'), 'appledouble', 'utf8')

  const db = new StateDatabase(dataDir)
  try {
    const archives = new ArchiveService(db)
    const overview = archives.listArchives({ projectRoot: wt, worktreeRoot: wt })
    const paths = overview.documents.map((d) => d.path)
    assert.ok(paths.includes('specs/software-spec.md'))
    assert.ok(!paths.some((p) => p.includes('.DS_Store') || p.includes('._')))
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }

  const badEntries = scanArchiveEntries([
    'package/dist/host/index.js',
    'package/.DS_Store',
    'package/dist/._client.js',
  ])
  assert.deepEqual(
    badEntries.map((f) => f.code),
    ['ARCHIVE_MACOS_JUNK', 'ARCHIVE_MACOS_JUNK'],
  )
})
