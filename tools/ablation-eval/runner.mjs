import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../..')
const CONFIG = JSON.parse(readFileSync(join(__dirname, 'config.json'), 'utf8'))

const WATCHED_AGENT_TEXT_PATHS = [
  'packages/spec-dev-drift/skills/GOVERNANCE.md',
  'packages/spec-dev-drift/skills/sdd-spec/SKILL.md',
  'packages/spec-dev-drift/skills/sdd-dev/SKILL.md',
  'packages/spec-dev-drift/skills/sdd-drift/SKILL.md',
  'docs/invariants.md',
  'docs/plan-review.md',
  'docs/performance.md',
  'docs/m0/STATUS.md',
  'README.md',
  'packages/spec-dev-drift/README.md',
]

function median(values) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * Audits an agent transcript JSONL/text file for which watched docs/skills
 * were actually opened by tool calls vs sitting unused in context.
 */
export function auditTranscriptLeaks(transcriptText) {
  const opened = []
  const neverOpened = []
  for (const relPath of WATCHED_AGENT_TEXT_PATHS) {
    const base = relPath.split('/').slice(-2).join('/')
    const hit = transcriptText.includes(relPath) || transcriptText.includes(base)
    if (hit) opened.push(relPath)
    else neverOpened.push(relPath)
  }
  return { opened, neverOpened }
}

/**
 * Strips branch names, commit SHAs, condition IDs, and identifying notes from a diff
 * so a separate judge model grades strictly blinded diffs + probe outputs.
 */
export function blindDiffText(rawDiff) {
  return rawDiff
    .replaceAll(/index [0-9a-f]{7,40}\.\.[0-9a-f]{7,40}/g, 'index [REDACTED]..[REDACTED]')
    .replaceAll(/\b(?:A_FULL|B_DOMAIN_PRUNED|C_MINIMAL_ROOT|audit\/agent-text-pruning|master)\b/g, '[REDACTED]')
}

export function evaluatePruneRule(conditionScorecards) {
  const rule = CONFIG.preRegisteredPruneRule
  const byId = new Map(conditionScorecards.map((c) => [c.conditionId, c]))
  const decisions = []
  const pairs = [
    ['A_FULL', 'B_DOMAIN_PRUNED'],
    ['B_DOMAIN_PRUNED', 'C_MINIMAL_ROOT'],
  ]
  for (const [largerId, smallerId] of pairs) {
    const larger = byId.get(largerId)
    const smaller = byId.get(smallerId)
    if (!larger || !smaller) continue
    const delta = Number((larger.medianScore - smaller.medianScore).toFixed(2))
    const meetsGain = delta >= rule.minMedianGainPoints
    const meetsProbe = larger.probePassCount >= rule.minProbePassReplicates
    decisions.push({
      comparison: `${largerId} vs ${smallerId}`,
      largerMedian: larger.medianScore,
      smallerMedian: smaller.medianScore,
      delta,
      largerProbePasses: `${larger.probePassCount}/${rule.replicatesPerCondition}`,
      decision: meetsGain && meetsProbe ? `KEEP_${largerId}` : `PRUNE_${largerId}`,
    })
  }
  return decisions
}

function runCommand(cmd, cwd) {
  const res = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8' })
  return {
    cmd,
    exitCode: res.status ?? 1,
    stdout: (res.stdout || '').slice(-4000),
    stderr: (res.stderr || '').slice(-4000),
  }
}

function prepareWorktree(worktreeDir, gitRef, skillsMode) {
  rmSync(worktreeDir, { recursive: true, force: true })
  execFileSync('git', ['worktree', 'add', '--detach', worktreeDir, gitRef], {
    cwd: REPO_ROOT,
    stdio: 'pipe',
  })
  if (skillsMode === 'none') {
    rmSync(join(worktreeDir, 'packages/spec-dev-drift/skills'), { recursive: true, force: true })
    rmSync(join(worktreeDir, 'docs'), { recursive: true, force: true })
  }
}

function main() {
  const args = process.argv.slice(2)
  const agentCmdTemplate = process.env.ABLATION_AGENT_CMD
  const outRoot = resolve(REPO_ROOT, '.lab/ablation-runs', `run-${Date.now()}`)
  const dryRun = args.includes('--dry-run') || !agentCmdTemplate

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: 'dry-run',
          message:
            'Set ABLATION_AGENT_CMD (e.g. \'dsh exec --prompt-file "{promptFile}" > "{transcriptFile}"\') to execute live 3x3 blinded replicates.',
          replicatesPerCondition: CONFIG.preRegisteredPruneRule.replicatesPerCondition,
          conditions: CONFIG.conditions.map((c) => c.id),
          tasks: CONFIG.tasks.map((t) => t.id),
          preRegisteredPruneRule: CONFIG.preRegisteredPruneRule,
        },
        null,
        2,
      ),
    )
    return
  }

  mkdirSync(join(outRoot, 'blinded'), { recursive: true })
  const keyMap = []

  for (const task of CONFIG.tasks) {
    for (const cond of CONFIG.conditions) {
      for (let rep = 1; rep <= CONFIG.preRegisteredPruneRule.replicatesPerCondition; rep += 1) {
        const wtDir = join(outRoot, 'worktrees', `${task.id}-${cond.id}-r${rep}`)
        const transcriptFile = join(outRoot, `transcript-${task.id}-${cond.id}-r${rep}.log`)
        const promptFile = join(outRoot, `prompt-${task.id}.txt`)
        writeFileSync(promptFile, task.prompt, 'utf8')

        try {
          prepareWorktree(wtDir, cond.gitRef, cond.skillsMode)
          const agentCmd = agentCmdTemplate
            .replaceAll('{promptFile}', promptFile)
            .replaceAll('{transcriptFile}', transcriptFile)
            .replaceAll('{cwd}', wtDir)
          runCommand(agentCmd, wtDir)

          const rawDiff = execFileSync('git', ['diff'], { cwd: wtDir, encoding: 'utf8' })
          const probeResults = task.probeCommands.map((cmd) => runCommand(cmd, wtDir))
          const transcriptText = existsSync(transcriptFile) ? readFileSync(transcriptFile, 'utf8') : ''
          const leakAudit = auditTranscriptLeaks(transcriptText)

          const submissionId = `SUB-${randomBytes(4).toString('hex')}`
          keyMap.push({ submissionId, taskId: task.id, conditionId: cond.id, replicate: rep, leakAudit })
          writeFileSync(
            join(outRoot, 'blinded', `${submissionId}.json`),
            JSON.stringify(
              {
                submissionId,
                taskId: task.id,
                diff: blindDiffText(rawDiff),
                probesPassed: probeResults.every((p) => p.exitCode === 0),
                probeResults,
              },
              null,
              2,
            ),
            'utf8',
          )
        } finally {
          try {
            execFileSync('git', ['worktree', 'remove', '--force', wtDir], { cwd: REPO_ROOT, stdio: 'pipe' })
          } catch {
            rmSync(wtDir, { recursive: true, force: true })
          }
        }
      }
    }
  }

  writeFileSync(join(outRoot, 'sealed-key-map.json'), JSON.stringify(keyMap, null, 2), 'utf8')
  console.log(JSON.stringify({ outRoot, blindedSubmissions: keyMap.length }, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
