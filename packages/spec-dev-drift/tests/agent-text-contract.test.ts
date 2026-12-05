import assert from 'node:assert/strict'
import test from 'node:test'
import { runAgentTextLint, TOTAL_BUNDLED_SKILLS_BUDGET_BYTES } from '../../../tools/agent-text-lint.mjs'

test('agent-facing text lint enforces skill byte budgets, zero double-injection, and mechanical security guards', () => {
  const report = runAgentTextLint()
  assert.equal(report.ok, true, `Agent text lint failed: ${JSON.stringify(report.findings, null, 2)}`)
  assert.ok(
    report.totalSkillBytes <= TOTAL_BUNDLED_SKILLS_BUDGET_BYTES,
    `Expected totalSkillBytes (${report.totalSkillBytes}) <= ${TOTAL_BUNDLED_SKILLS_BUDGET_BYTES}`,
  )
})
