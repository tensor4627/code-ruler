import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { captureWorktreeSnapshot } from '../src/proposals/snapshot.ts'

test('snapshot captures regular UTF-8 files, absent files, and rejects binary/invalid-utf8/escapes/absolute/symlinks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdd-snap-'))
  const worktree = join(dir, 'wt')
  const outside = join(dir, 'outside')
  mkdirSync(join(worktree, 'docs'), { recursive: true })
  mkdirSync(outside, { recursive: true })

  try {
    writeFileSync(join(worktree, 'docs/readme.md'), '你好\r\nworld\r\n', 'utf8')
    writeFileSync(join(worktree, 'bin.dat'), Buffer.from([0x41, 0x00, 0x42]))
    writeFileSync(join(worktree, 'bad-utf8.txt'), Buffer.from([0xff, 0xfe, 0x80]))
    writeFileSync(join(outside, 'secret.txt'), 'outside\n', 'utf8')

    // Valid UTF-8 file
    const okSnap = captureWorktreeSnapshot(worktree, './docs/readme.md')
    assert.equal(okSnap.status, 'ok')
    assert.equal(okSnap.exists, true)
    assert.equal(okSnap.path, 'docs/readme.md')
    assert.equal(okSnap.text, '你好\r\nworld\r\n')

    // Absent file
    const absentSnap = captureWorktreeSnapshot(worktree, 'docs/new.md')
    assert.equal(absentSnap.status, 'ok')
    assert.equal(absentSnap.exists, false)
    assert.equal(absentSnap.sha256, null)

    // Binary file
    const binSnap = captureWorktreeSnapshot(worktree, 'bin.dat')
    assert.equal(binSnap.status, 'unsupported')
    assert.equal(binSnap.reason, 'binary_file')

    // Invalid UTF-8
    const badUtf8 = captureWorktreeSnapshot(worktree, 'bad-utf8.txt')
    assert.equal(badUtf8.status, 'unsupported')
    assert.equal(badUtf8.reason, 'invalid_utf8')

    // Path traversal escaping worktree
    const esc = captureWorktreeSnapshot(worktree, '../outside/secret.txt')
    assert.equal(esc.status, 'unsupported')
    assert.equal(esc.reason, 'path_escapes_worktree')

    // Absolute path
    const absWin = captureWorktreeSnapshot(worktree, 'C:\\temp\\x.txt')
    assert.equal(absWin.status, 'unsupported')
    assert.equal(absWin.reason, 'absolute_path')

    const absPosix = captureWorktreeSnapshot(worktree, '/etc/passwd')
    assert.equal(absPosix.status, 'unsupported')
    assert.equal(absPosix.reason, 'absolute_path')

    // Directory instead of regular file
    const dirSnap = captureWorktreeSnapshot(worktree, 'docs')
    assert.equal(dirSnap.status, 'unsupported')
    assert.equal(dirSnap.reason, 'not_regular_file')

    // Symlink / junction check (junction works on Windows without elevated privilege)
    const linkDir = join(worktree, 'linked-outside')
    symlinkSync(outside, linkDir, process.platform === 'win32' ? 'junction' : 'dir')
    const symSnap = captureWorktreeSnapshot(worktree, 'linked-outside/secret.txt')
    assert.equal(symSnap.status, 'unsupported')
    assert.equal(symSnap.reason, 'symlink')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
