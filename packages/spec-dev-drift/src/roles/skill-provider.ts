import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { DshSkillCandidate, DshSkillDefinition, DshSkillProvider } from '../host/dsh-types.ts'

export const SDD_SKILL_PROVIDER_NAME = 'spec-dev-drift'
export const BUNDLED_SKILL_RANK = 600

const SKILLS_DIR_URL = new URL('../../skills/', import.meta.url)
const SKILLS_DIR_PATH = fileURLToPath(SKILLS_DIR_URL)

const RESOURCE_BASE = {
  kind: 'directory',
  path: SKILLS_DIR_PATH,
} as const

const INVOCATION = {
  modelInvocable: true,
  userInvocable: true,
} as const

interface BundledSkillSpec {
  readonly name: string
  readonly description: string
  readonly fileUrl: URL
}

const BUNDLED_SKILL_SPECS: readonly BundledSkillSpec[] = [
  {
    name: 'sdd-spec',
    description: '为已绑定项目起草、澄清和修订正式规范提案，将精确差异与可执行验收条件交给维护者审阅。',
    fileUrl: new URL('../../skills/sdd-spec/SKILL.md', import.meta.url),
  },
  {
    name: 'sdd-dev',
    description: '根据已确认的约定实施功能或修复，运行针对性验证，并将未决契约或偏差交给适当角色。',
    fileUrl: new URL('../../skills/sdd-dev/SKILL.md', import.meta.url),
  },
  {
    name: 'sdd-drift',
    description: '在独立只读会话中核对实现、规范、测试与授权证据，输出带行号锚点的可复查审计结论。',
    fileUrl: new URL('../../skills/sdd-drift/SKILL.md', import.meta.url),
  },
]

const CANDIDATES: readonly DshSkillCandidate[] = BUNDLED_SKILL_SPECS.map((spec) => ({
  name: spec.name,
  description: spec.description,
  invocation: INVOCATION,
  provider: SDD_SKILL_PROVIDER_NAME,
  source: 'bundled',
  resourceBase: RESOURCE_BASE,
  rank: BUNDLED_SKILL_RANK,
  locator: spec.fileUrl,
}))

export function getBundledSkillCandidates(): readonly DshSkillCandidate[] {
  return CANDIDATES
}

export function createBundledSkillProvider(): DshSkillProvider {
  const byName = new Map(BUNDLED_SKILL_SPECS.map((s) => [s.name, s]))

  return {
    name: SDD_SKILL_PROVIDER_NAME,
    list: () => Promise.resolve(CANDIDATES),
    async get(candidate: DshSkillCandidate): Promise<DshSkillDefinition> {
      const spec = byName.get(candidate.name)
      if (!spec) {
        throw new Error(`Unknown bundled skill: ${candidate.name}`)
      }
      const content = await readFile(spec.fileUrl, 'utf8')
      return {
        name: spec.name,
        description: spec.description,
        invocation: INVOCATION,
        provider: SDD_SKILL_PROVIDER_NAME,
        source: 'bundled',
        resourceBase: RESOURCE_BASE,
        content,
      }
    },
  }
}
