import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const SKILL_BYTE_BUDGETS = {
  'packages/spec-dev-drift/skills/GOVERNANCE.md': 900,
  'packages/spec-dev-drift/skills/sdd-spec/SKILL.md': 900,
  'packages/spec-dev-drift/skills/sdd-dev/SKILL.md': 900,
  'packages/spec-dev-drift/skills/sdd-drift/SKILL.md': 900,
}

export const TOTAL_BUNDLED_SKILLS_BUDGET_BYTES = 3400

const FORBIDDEN_DRIFT_TOOLS = [
  'write',
  'edit',
  'apply_patch',
  'bash',
  'pwsh',
  'subagent',
  'sdd_propose',
  'decide',
  'applyApproved',
]

function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return null
  const out = {}
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx === -1) continue
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }
  return out
}

export function runAgentTextLint(options = {}) {
  const repoRoot = options.repoRoot
    ? resolve(options.repoRoot)
    : resolve(dirname(fileURLToPath(import.meta.url)), '..')

  const findings = []
  let totalSkillBytes = 0
  const skillSizes = {}

  for (const [relPath, maxBytes] of Object.entries(SKILL_BYTE_BUDGETS)) {
    const absPath = join(repoRoot, relPath)
    if (!existsSync(absPath)) {
      findings.push({ file: relPath, code: 'SKILL_MISSING', message: `Missing required skill file: ${relPath}` })
      continue
    }
    const bytes = statSync(absPath).size
    skillSizes[relPath] = bytes
    totalSkillBytes += bytes
    if (bytes > maxBytes) {
      findings.push({
        file: relPath,
        code: 'SKILL_BUDGET_EXCEEDED',
        message: `${relPath} is ${bytes} bytes (budget <= ${maxBytes} bytes). Prune prose that restates code/types.`,
      })
    }

    const content = readFileSync(absPath, 'utf8')
    if (relPath.endsWith('SKILL.md')) {
      const fm = parseFrontmatter(content)
      if (!fm?.name || !fm?.description) {
        findings.push({
          file: relPath,
          code: 'SKILL_FRONTMATTER_INVALID',
          message: `${relPath} must contain YAML frontmatter with name and description.`,
        })
      }
      if (!content.includes('GOVERNANCE.md')) {
        findings.push({
          file: relPath,
          code: 'SKILL_GOVERNANCE_REF_MISSING',
          message: `${relPath} must reference GOVERNANCE.md.`,
        })
      }
    }
    if (/\b0\.1\.0-dev\.0\b/.test(content)) {
      findings.push({
        file: relPath,
        code: 'STALE_VERSION_PROSE',
        message: `${relPath} contains stale version string 0.1.0-dev.0.`,
      })
    }
  }

  if (totalSkillBytes > TOTAL_BUNDLED_SKILLS_BUDGET_BYTES) {
    findings.push({
      file: 'packages/spec-dev-drift/skills',
      code: 'TOTAL_SKILL_BUDGET_EXCEEDED',
      message: `Total bundled skills size is ${totalSkillBytes} bytes (budget <= ${TOTAL_BUNDLED_SKILLS_BUDGET_BYTES} bytes).`,
    })
  }

  // Enforce zero double-injection of GOVERNANCE.md inside buildRolePrompt in dispatch.ts
  const dispatchRel = 'packages/spec-dev-drift/src/host/dispatch.ts'
  const dispatchPath = join(repoRoot, dispatchRel)
  if (existsSync(dispatchPath)) {
    const dispatchText = readFileSync(dispatchPath, 'utf8')
    const buildFnMatch = /function buildRolePrompt\([\s\S]*?\n\}/.exec(dispatchText)
    if (buildFnMatch && buildFnMatch[0].includes('GOVERNANCE.md')) {
      findings.push({
        file: dispatchRel,
        code: 'PROMPT_DOUBLE_INJECTION',
        message: 'buildRolePrompt must not repeat GOVERNANCE.md instructions already injected by renderRoleDirective.',
      })
    }
  }

  // Mechanically verify drift-guard allowlist contains no write/exec/auth tools
  const driftGuardRel = 'packages/spec-dev-drift/src/roles/drift-guard.ts'
  const driftGuardPath = join(repoRoot, driftGuardRel)
  if (existsSync(driftGuardPath)) {
    const guardText = readFileSync(driftGuardPath, 'utf8')
    const setMatch = /DRIFT_ALLOWED_TOOLS\s*=\s*new Set<string>\(\[([\s\S]*?)\]\)/.exec(guardText)
    if (!setMatch) {
      findings.push({ file: driftGuardRel, code: 'DRIFT_ALLOWLIST_NOT_FOUND', message: 'Could not locate DRIFT_ALLOWED_TOOLS.' })
    } else {
      for (const bad of FORBIDDEN_DRIFT_TOOLS) {
        if (setMatch[1].includes(`'${bad}'`) || setMatch[1].includes(`"${bad}"`)) {
          findings.push({
            file: driftGuardRel,
            code: 'DRIFT_ALLOWLIST_VIOLATION',
            message: `Forbidden tool "${bad}" found in DRIFT_ALLOWED_TOOLS.`,
          })
        }
      }
    }
  }

  // Mechanically verify model tools never expose decide/applyApproved
  const toolsRel = 'packages/spec-dev-drift/src/host/tools.ts'
  const toolsPath = join(repoRoot, toolsRel)
  if (existsSync(toolsPath)) {
    const toolsText = readFileSync(toolsPath, 'utf8')
    for (const forbiddenTool of ['sdd_approve', 'sdd_decide', 'sdd_apply']) {
      if (toolsText.includes(`name: '${forbiddenTool}'`) || toolsText.includes(`name: "${forbiddenTool}"`)) {
        findings.push({
          file: toolsRel,
          code: 'UNAUTHORIZED_MODEL_TOOL',
          message: `Model tool surface must never register authorizing tool "${forbiddenTool}".`,
        })
      }
    }
  }

  return {
    ok: findings.length === 0,
    totalSkillBytes,
    budgetBytes: TOTAL_BUNDLED_SKILLS_BUDGET_BYTES,
    skillSizes,
    findings,
  }
}

function main() {
  const report = runAgentTextLint()
  console.log(JSON.stringify(report, null, 2))
  if (!report.ok) {
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
