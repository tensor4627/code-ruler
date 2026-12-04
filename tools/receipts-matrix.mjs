import { readdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const receiptsDir = resolve(root, 'docs/m0/receipts')
const outPath = resolve(root, 'docs/m0/STATUS.md')

const files = (await readdir(receiptsDir))
  .filter((name) => name.endsWith('.json'))
  .sort()

const rows = []
for (const file of files) {
  const raw = await readFile(resolve(receiptsDir, file), 'utf8')
  const data = JSON.parse(raw)
  rows.push({ file, ...data })
}

const summary = { passed: 0, failed: 0, blocked: 0, not_run: 0 }
for (const r of rows) {
  if (r.result in summary) summary[r.result] += 1
}

const lines = [
  '# M0 宿主实测与阻塞状态矩阵',
  '',
  '本文件由 `tools/receipts-matrix.mjs` 根据 `docs/m0/receipts/*.json` 自动生成。',
  '',
  `- passed: ${summary.passed}`,
  `- failed: ${summary.failed}`,
  `- blocked: ${summary.blocked}`,
  `- not_run: ${summary.not_run}`,
  '',
  '| 检查项 | Profile | DSH | Node / Electron | 状态 | 归档 SHA-256（前 12 位） | 观测摘要 / 阻点 | 回执 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
]

for (const r of rows) {
  const host = r.host ?? {}
  const runtime = [host.node ? `node ${host.node}` : null, host.electron ? `electron ${host.electron}` : null]
    .filter(Boolean)
    .join(' / ') || '-'
  const sha = typeof r.pluginArchiveSha256 === 'string' ? `\`${r.pluginArchiveSha256.slice(0, 12)}\`` : '-'
  const noteParts = []
  if (r.observed) noteParts.push(String(r.observed))
  if (r.blocker) noteParts.push(`阻点: ${r.blocker}`)
  const note = (noteParts.join('；') || '-').replaceAll('|', '\\|').replace(/\r?\n/g, ' ')
  lines.push(
    `| ${r.check} | ${host.profile ?? '-'} | ${host.dsh ?? '-'} | ${runtime} | \`${r.result}\` | ${sha} | ${note} | [JSON](receipts/${r.file}) |`,
  )
}

lines.push('')
await writeFile(outPath, lines.join('\n'), 'utf8')
console.log(`Generated ${outPath} from ${rows.length} receipts.`)
