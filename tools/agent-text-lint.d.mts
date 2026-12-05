export interface AgentTextLintFinding {
  readonly file: string
  readonly code: string
  readonly message: string
}

export interface AgentTextLintReport {
  readonly ok: boolean
  readonly totalSkillBytes: number
  readonly budgetBytes: number
  readonly skillSizes: Readonly<Record<string, number>>
  readonly findings: readonly AgentTextLintFinding[]
}

export declare const SKILL_BYTE_BUDGETS: Readonly<Record<string, number>>
export declare const TOTAL_BUNDLED_SKILLS_BUDGET_BYTES: number
export declare function runAgentTextLint(options?: { readonly repoRoot?: string }): AgentTextLintReport
