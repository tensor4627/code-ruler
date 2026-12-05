import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { createUnifiedDiff } from '../src/proposals/diff.ts'

function applyHunksInMemory(beforeText: string | null, patchText: string): string | null {
  if (!patchText) return beforeText
  const lines = patchText.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()

  let i = 0
  if (lines[i]?.startsWith('diff --git ')) i += 1
  if (lines[i]?.startsWith('new file mode ') || lines[i]?.startsWith('deleted file mode ')) i += 1

  const headerFrom = lines[i]?.slice(4)
  const headerTo = lines[i + 1]?.slice(4)
  i += 2
  if (headerTo === '/dev/null') return null

  const beforeLines: string[] = []
  if (beforeText !== null && beforeText.length > 0) {
    let start = 0
    for (let j = 0; j < beforeText.length; j += 1) {
      if (beforeText.charCodeAt(j) === 10) {
        beforeLines.push(beforeText.slice(start, j + 1))
        start = j + 1
      }
    }
    if (start < beforeText.length) beforeLines.push(beforeText.slice(start))
  }

  const out: string[] = []
  let oldIdx = 0 // 0-based into beforeLines

  while (i < lines.length) {
    const hdr = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@$/.exec(lines[i])
    assert.ok(hdr, `Invalid hunk header: ${lines[i]}`)
    const oldStart = Number.parseInt(hdr[1], 10)
    const oldCount = hdr[2] !== undefined ? Number.parseInt(hdr[2], 10) : 1
    i += 1

    const targetOldIdx = oldCount === 0 ? oldStart : oldStart - 1
    while (oldIdx < targetOldIdx) {
      out.push(beforeLines[oldIdx])
      oldIdx += 1
    }

    while (i < lines.length && !lines[i].startsWith('@@ ')) {
      const marker = lines[i][0]
      const body = lines[i].slice(1)
      const hasNoNewline = i + 1 < lines.length && lines[i + 1] === '\\ No newline at end of file'
      const lineStr = hasNoNewline ? body : `${body}\n`
      if (marker === ' ') {
        assert.equal(beforeLines[oldIdx], lineStr, `Context mismatch at old line ${oldIdx + 1}`)
        out.push(lineStr)
        oldIdx += 1
      } else if (marker === '-') {
        assert.equal(beforeLines[oldIdx], lineStr, `Delete mismatch at old line ${oldIdx + 1}`)
        oldIdx += 1
      } else if (marker === '+') {
        out.push(lineStr)
      } else {
        assert.fail(`Unexpected diff marker line: ${lines[i]}`)
      }
      i += hasNoNewline ? 2 : 1
    }
  }

  while (oldIdx < beforeLines.length) {
    out.push(beforeLines[oldIdx])
    oldIdx += 1
  }

  if (headerFrom === '/dev/null' && out.length === 0) return ''
  return out.join('')
}

test('Verification A: the hotfix patch preserves exact hunk headers, context and line bytes', () => {
  const before = [
    'export async function exportRows(rows, options) {',
    '  const headers = chooseHeaders(rows)',
    '  const target = resolveTarget(options)',
    '  const body = encodeCsv(rows, headers)',
    '  const metadata = describe(headers)',
    '  await writeFile(target, body)',
    '  reportExport(target, metadata)',
    '  return target',
    '}',
    '',
    'function resolveTarget(options) {',
    "  return options.output ?? 'export.csv'",
    '}',
    '',
  ].join('\n')
  const after = before
    .replace('  const body = encodeCsv(rows, headers)', '  const validated = validateRows(rows)\n  const body = encodeCsv(validated, headers)')
    .replace("'export.csv'", "'report.csv'")

  const expectedPatch = [
    '--- a/src/export-flow.mjs',
    '+++ b/src/export-flow.mjs',
    '@@ -1,7 +1,8 @@',
    ' export async function exportRows(rows, options) {',
    '   const headers = chooseHeaders(rows)',
    '   const target = resolveTarget(options)',
    '-  const body = encodeCsv(rows, headers)',
    '+  const validated = validateRows(rows)',
    '+  const body = encodeCsv(validated, headers)',
    '   const metadata = describe(headers)',
    '   await writeFile(target, body)',
    '   reportExport(target, metadata)',
    '@@ -9,5 +10,5 @@',
    ' }',
    ' ',
    ' function resolveTarget(options) {',
    "-  return options.output ?? 'export.csv'",
    "+  return options.output ?? 'report.csv'",
    ' }',
    '',
  ].join('\n')
  assert.equal(createUnifiedDiff('src/export-flow.mjs', before, after).patch, expectedPatch)
})

test('Verification B: git apply reproduces exact bytes for Unicode, CRLF, no-EOF-newline, long files, add, delete', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdd-diff-git-'))
  try {
    execFileSync('git', ['init'], { cwd: dir })
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir })

    const cases: Array<{ name: string; path: string; before: string | null; after: string | null }> = [
      {
        name: 'unicode-and-crlf',
        path: 'docs/unicode.txt',
        before: '第一行\r\n第二行 🚀\r\n第三行\r\n',
        after: '第一行\r\n第二行 ✨ 更新\r\n第三行\r\n第四行\r\n',
      },
      {
        name: 'no-trailing-newline-both',
        path: 'no-eol.txt',
        before: 'alpha\nbeta',
        after: 'alpha\ngamma',
      },
      {
        name: 'add-trailing-newline',
        path: 'add-eol.txt',
        before: 'line1\nline2',
        after: 'line1\nline2\nline3\n',
      },
      {
        name: 'remove-trailing-newline',
        path: 'rm-eol.txt',
        before: 'line1\nline2\n',
        after: 'line1\nline2',
      },
      {
        name: 'long-file-multi-hunk',
        path: 'long.txt',
        before: Array.from({ length: 120 }, (_, idx) => `row-${idx + 1}`).join('\n') + '\n',
        after:
          Array.from({ length: 120 }, (_, idx) =>
            idx === 4 ? 'row-5-edited' : idx === 89 ? 'row-90-edited' : `row-${idx + 1}`,
          ).join('\n') + '\n',
      },
      {
        name: 'add-new-file',
        path: 'sub/added.txt',
        before: null,
        after: 'hello\r\nworld',
      },
      {
        name: 'delete-existing-file',
        path: 'sub/removed.txt',
        before: 'old-1\nold-2\n',
        after: null,
      },
      {
        name: 'add-empty-file',
        path: 'sub/empty-added.txt',
        before: null,
        after: '',
      },
      {
        name: 'delete-empty-file',
        path: 'sub/empty-removed.txt',
        before: '',
        after: null,
      },
    ]

    for (const c of cases) {
      const workDir = join(dir, c.name)
      mkdirSync(workDir, { recursive: true })
      execFileSync('git', ['init'], { cwd: workDir })
      execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: workDir })

      const targetPath = join(workDir, c.path)
      mkdirSync(dirname(targetPath), { recursive: true })
      if (c.before !== null) {
        writeFileSync(targetPath, Buffer.from(c.before, 'utf8'))
      }

      const result = createUnifiedDiff(c.path, c.before, c.after)
      const patchFile = join(workDir, 'test.patch')
      writeFileSync(patchFile, Buffer.from(result.patch, 'utf8'))
      execFileSync('git', ['apply', '--binary', '--whitespace=nowarn', patchFile], { cwd: workDir })

      if (c.after === null) {
        assert.throws(() => readFileSync(targetPath), /ENOENT/, `${c.name}: deleted file must not exist`)
      } else {
        const actual = readFileSync(targetPath)
        assert.deepEqual(actual, Buffer.from(c.after, 'utf8'), `${c.name}: byte mismatch after git apply`)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Randomized Myers diff test (300 seeded cases) reconstructs exact after bytes', () => {
  let seed = 0x12345678
  const nextRand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed
  }
  const vocab = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', '中文', 'line\r', 'zeta']

  const genDoc = (): string | null => {
    const mode = nextRand() % 20
    if (mode === 0) return ''
    const len = 1 + (nextRand() % 35)
    const lines: string[] = []
    for (let i = 0; i < len; i += 1) {
      lines.push(vocab[nextRand() % vocab.length])
    }
    const trailingNewline = (nextRand() % 3) !== 0
    return trailingNewline ? lines.join('\n') + '\n' : lines.join('\n')
  }

  for (let t = 0; t < 300; t += 1) {
    const before = t % 25 === 0 ? null : genDoc()
    const after = t % 29 === 0 ? null : genDoc()
    if (before === null && after === null) continue
    const diff = createUnifiedDiff('rand.txt', before, after)
    const reconstructed = applyHunksInMemory(before, diff.patch)
    assert.equal(reconstructed, after, `Seeded case ${t} failed reconstruction`)
  }
})
