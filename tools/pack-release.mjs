import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runHygieneScan } from './hygiene-check.mjs'

function runNpm(args, cwd) {
  const env =
    process.platform === 'darwin'
      ? { ...process.env, COPYFILE_DISABLE: '1' }
      : process.env
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe'
    return execFileSync(comspec, ['/d', '/s', '/c', 'npm.cmd', ...args], {
      cwd,
      encoding: 'utf8',
      env,
    })
  }
  return execFileSync('npm', args, {
    cwd,
    encoding: 'utf8',
    env,
  })
}

function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const pkgDir = join(repoRoot, 'packages', 'spec-dev-drift')
  const distDir = join(repoRoot, 'dist')
  const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))

  runNpm(['run', 'build'], pkgDir)

  mkdirSync(distDir, { recursive: true })
  const packOut = runNpm(['pack', '--pack-destination', '../../dist'], pkgDir).trim()
  const lines = packOut.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const expectedName = `${manifest.name}-${manifest.version}.tgz`
  const tgzName = lines.find((l) => l.endsWith('.tgz')) ?? expectedName
  const tgzPath = resolve(distDir, tgzName)

  if (!existsSync(tgzPath)) {
    throw new Error(`Expected packed tarball was not found at ${tgzPath}`)
  }

  const tgzBytes = readFileSync(tgzPath)
  const sha256 = createHash('sha256').update(tgzBytes).digest('hex')
  const sha256Path = `${tgzPath}.sha256`
  writeFileSync(sha256Path, `${sha256}  ${tgzName}\n`, 'utf8')

  const hygiene = runHygieneScan({ repoRoot, tgzPath })
  if (!hygiene.clean) {
    console.error(JSON.stringify({ hygieneClean: false, findings: hygiene.findings }, null, 2))
    process.exitCode = 1
    return
  }

  const stat = statSync(tgzPath)
  console.log(
    JSON.stringify(
      {
        name: manifest.name,
        version: manifest.version,
        tgzPath,
        sha256Path,
        sha256,
        sizeBytes: stat.size,
        scannedSourceFiles: hygiene.scannedSourceFiles,
        archiveEntries: hygiene.scannedArchiveEntries,
        hygieneClean: hygiene.clean,
      },
      null,
      2,
    ),
  )
}

main()
