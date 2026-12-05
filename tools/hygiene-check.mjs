import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HYGIENE_RULES = [
  {
    code: 'ABS_USER_HOME_WIN',
    description: 'Windows user home absolute path',
    regex: /[A-Za-z]:\\Users\\[^\\\s"'`<>|]+/g,
  },
  {
    code: 'ABS_USER_HOME_POSIX',
    description: 'POSIX user home absolute path',
    regex: /(?:^|[\s"'`(=:])(\/(?:Users|home)\/[^\s"'`<>|]+)/g,
  },
  {
    code: 'ABS_LOCAL_DATA_WIN',
    description: 'Windows local workspace data path',
    regex: /[A-Za-z]:\\data\\[^\\\s"'`<>|]+/gi,
  },
  {
    code: 'SECRET_SK_TOKEN',
    description: 'sk- API token pattern',
    regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  },
  {
    code: 'SECRET_GHP_TOKEN',
    description: 'GitHub PAT token pattern',
    regex: /\bghp_[A-Za-z0-9]{20,}\b/g,
  },
  {
    code: 'SECRET_AWS_KEY',
    description: 'AWS Access Key ID pattern',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  {
    code: 'SECRET_PRIVATE_KEY',
    description: 'PEM private key header',
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  },
  {
    code: 'SECRET_BEARER_TOKEN',
    description: 'Bearer authorization token',
    regex: /\bBearer [A-Za-z0-9._-]{20,}\b/g,
  },
]

const FORBIDDEN_ARCHIVE_PATTERNS = [
  { code: 'ARCHIVE_TESTS_DIR', regex: /(?:^|\/)tests\//i },
  { code: 'ARCHIVE_CREDENTIALS', regex: /\.credentials(?:\.yaml|\.json)?$/i },
  { code: 'ARCHIVE_SQLITE', regex: /\.(?:sqlite|sqlite-wal|sqlite-shm|db)$/i },
  { code: 'ARCHIVE_BACKUP', regex: /\.bak-/i },
  { code: 'ARCHIVE_ENV_FILE', regex: /(?:^|\/)\.env(?:\.[^/]*)?$/i },
  { code: 'ARCHIVE_MACOS_JUNK', regex: /(?:^|\/)(?:\.DS_Store|\._[^/]+)$/i },
]

export function scanContentForHygiene(relPath, text) {
  const findings = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    for (const rule of HYGIENE_RULES) {
      rule.regex.lastIndex = 0
      const m = rule.regex.exec(line)
      if (m) {
        findings.push({
          file: relPath,
          line: i + 1,
          code: rule.code,
          description: rule.description,
        })
      }
    }
  }
  return findings
}

export function scanArchiveEntries(entryPaths) {
  const findings = []
  for (const entry of entryPaths) {
    const normalized = String(entry).replaceAll('\\', '/').replace(/^package\//, '')
    for (const pat of FORBIDDEN_ARCHIVE_PATTERNS) {
      if (pat.regex.test(normalized)) {
        findings.push({
          file: normalized,
          line: 0,
          code: pat.code,
          description: `Forbidden archive entry: ${normalized}`,
        })
      }
    }
  }
  return findings
}

function collectFiles(absTarget, repoRoot, out) {
  if (!existsSync(absTarget)) return
  const st = statSync(absTarget)
  if (st.isFile()) {
    out.push({ abs: absTarget, rel: relative(repoRoot, absTarget).replaceAll('\\', '/') })
    return
  }
  if (st.isDirectory()) {
    for (const name of readdirSync(absTarget)) {
      if (name === 'node_modules' || name === '.git' || name === '.DS_Store' || name.startsWith('._')) continue
      collectFiles(join(absTarget, name), repoRoot, out)
    }
  }
}

function scanDirectoryRoot(targetRoot, baseLabel, findings) {
  const files = []
  collectFiles(targetRoot, targetRoot, files)
  for (const f of files) {
    const buf = readFileSync(f.abs)
    if (buf.includes(0)) continue
    const text = buf.toString('utf8')
    findings.push(...scanContentForHygiene(`${baseLabel}/${f.rel}`, text))
  }
}

export function runHygieneScan(options = {}) {
  const repoRoot = options.repoRoot
    ? resolve(options.repoRoot)
    : resolve(dirname(fileURLToPath(import.meta.url)), '..')

  const targets = [
    join(repoRoot, 'docs'),
    join(repoRoot, 'packages/spec-dev-drift/src'),
    join(repoRoot, 'packages/spec-dev-drift/skills'),
    join(repoRoot, 'packages/spec-dev-drift/package.json'),
    join(repoRoot, 'packages/spec-dev-drift/cordis.patch.yml'),
    join(repoRoot, 'packages/spec-dev-drift/README.md'),
  ]

  const filesToScan = []
  for (const t of targets) {
    collectFiles(t, repoRoot, filesToScan)
  }

  const findings = []
  for (const f of filesToScan) {
    const buf = readFileSync(f.abs)
    if (buf.includes(0)) continue
    findings.push(...scanContentForHygiene(f.rel, buf.toString('utf8')))
  }

  let archiveFileCount = 0
  if (options.tgzPath) {
    const absTgz = resolve(options.tgzPath)
    const listingRaw = execFileSync('tar', ['-tzf', absTgz], { encoding: 'utf8' })
    const entries = listingRaw.split(/\r?\n/).filter(Boolean)
    archiveFileCount = entries.length
    findings.push(...scanArchiveEntries(entries))

    const extractDir = mkdtempSync(join(tmpdir(), 'sdd-hygiene-tgz-'))
    try {
      execFileSync('tar', ['-xzf', absTgz, '-C', extractDir])
      scanDirectoryRoot(extractDir, 'tgz', findings)
    } finally {
      rmSync(extractDir, { recursive: true, force: true })
    }
  }

  return {
    scannedSourceFiles: filesToScan.length,
    scannedArchiveEntries: archiveFileCount,
    findings,
    clean: findings.length === 0,
  }
}

function main() {
  const tgzIdx = process.argv.indexOf('--tgz')
  const tgzPath = tgzIdx !== -1 && process.argv[tgzIdx + 1] ? process.argv[tgzIdx + 1] : undefined
  const report = runHygieneScan({ tgzPath })
  console.log(
    JSON.stringify({
      scannedSourceFiles: report.scannedSourceFiles,
      scannedArchiveEntries: report.scannedArchiveEntries,
      findingCount: report.findings.length,
      clean: report.clean,
      findings: report.findings,
    }, null, 2),
  )
  if (!report.clean) {
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
