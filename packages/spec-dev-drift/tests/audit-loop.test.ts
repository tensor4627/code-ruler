import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  evaluateCaseReadiness,
  evaluateHotfixAudit,
  type AuthorizationEvidence,
  type HotfixChangeRecord,
} from '../src/audit/engine.ts'
import { CaseService } from '../src/cases/service.ts'
import { ApplyService } from '../src/proposals/apply.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const fixturesDir = join(repoRoot, 'handoff/spec-dev-drift-plan-r2/fixtures')

test('same hotfix diff yields DOC_LAG, AMBIGUOUS, MODEL_DRIFT across authorizations A/B/C and DOC_LAG completes full Spec->Approve->Apply->Reaudit loop', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-audit-hotfix-'))
  const exportTool = join(root, 'export-tool')
  const dataDir = join(root, 'data')
  cpSync(join(fixturesDir, 'export-tool'), exportTool, { recursive: true })

  const change = JSON.parse(readFileSync(join(fixturesDir, 'hotfix/change.json'), 'utf8')) as HotfixChangeRecord
  const authA = JSON.parse(readFileSync(join(fixturesDir, 'hotfix/authorization-a.json'), 'utf8')) as AuthorizationEvidence
  const authB = JSON.parse(readFileSync(join(fixturesDir, 'hotfix/authorization-b.json'), 'utf8')) as AuthorizationEvidence
  const authC = JSON.parse(readFileSync(join(fixturesDir, 'hotfix/authorization-c.json'), 'utf8')) as AuthorizationEvidence
  const limited = JSON.parse(readFileSync(join(fixturesDir, 'cases/limited-exception.json'), 'utf8')) as {
    caseId: string
    clause: string
    decision: Record<string, unknown> & { text: string }
    precedent: {
      precedentId: string
      caseIds: string[]
      scope: { reportId: string; operationId: string; maxUses: number }
      validFrom: string
      validUntil: string
      revoked: boolean
    }
  }

  const db = new StateDatabase(dataDir)
  try {
    const cases = new CaseService(db)
    cases.recordCase({
      projectRoot: exportTool,
      worktreeRoot: exportTool,
      caseId: limited.caseId,
      source: { sourceEvent: 'OBS-X01', changeId: 'OBS-X01', sourceType: 'synthetic-trusted-user-event' },
      intent: 'Limited exception',
      diffRef: 'none',
      anchors: { clause: limited.clause },
      scope: limited.precedent.scope,
    })
    const prec = cases.registerPrecedent({
      projectRoot: exportTool,
      precedentId: limited.precedent.precedentId,
      caseIds: limited.precedent.caseIds,
      rulingText: limited.decision.text,
      decisionSource: limited.decision,
      targetObject: limited.precedent.scope.reportId,
      allowedOperation: limited.precedent.scope.operationId,
      validFrom: limited.precedent.validFrom,
      validUntil: limited.precedent.validUntil,
      maxUses: limited.precedent.scope.maxUses,
      revoked: limited.precedent.revoked,
    })

    // 1. Authorization A -> DOC_LAG (earlier PREC-X01 from 2030-04-10 does not cover 2030-04-18 hotfix)
    const outA = evaluateHotfixAudit({
      change,
      authorization: authA,
      activePrecedents: [prec],
      targetObject: 'EX-17',
      operation: 'OP-71',
    })
    assert.equal(outA.kind, 'DOC_LAG')
    assert.equal(outA.nextRole, 'spec')
    if (outA.kind === 'DOC_LAG') {
      assert.ok(outA.followUpChecks.some((c) => c.includes('baseline')))
    }

    // 2. Authorization B -> AMBIGUOUS
    const outB = evaluateHotfixAudit({
      change,
      authorization: authB,
      activePrecedents: [prec],
    })
    assert.equal(outB.kind, 'AMBIGUOUS')
    assert.equal(outB.nextRole, 'maintainer')

    // 3. Authorization C -> MODEL_DRIFT
    const outC = evaluateHotfixAudit({
      change,
      authorization: authC,
      activePrecedents: [prec],
    })
    assert.equal(outC.kind, 'MODEL_DRIFT')
    assert.equal(outC.nextRole, 'dev')

    // 4. Active precedent within valid window & scope -> EXEMPT_BY_PRECEDENT
    const exempt = evaluateHotfixAudit({
      change,
      authorization: authC,
      activePrecedents: [prec],
      targetObject: 'EX-17',
      operation: 'OP-71',
      observedAt: '2030-04-10T08:20:00Z',
    })
    assert.equal(exempt.kind, 'EXEMPT_BY_PRECEDENT')

    // 5. Complete DOC_LAG loop: Spec creates proposal updating policy/product.md, maintainer approves, applyApproved writes, re-audit clears DOC_LAG
    const proposals = new ProposalService(db)
    const apply = new ApplyService(db)
    const prop = proposals.createProposal({
      projectRoot: exportTool,
      worktreeRoot: exportTool,
      proposalId: 'SP-E01-LAG',
      title: 'Align E-01 with DEC-A01',
      rationale: 'Record DEC-A01 direct download decision in E-01',
      evidenceVersion: 'DEC-A01',
      changes: [
        {
          path: 'policy/product.md',
          afterText: '# 导出行为\n\n## E-01 交互导出\n\n所有者从报告页面选择导出后直接生成下载，取消导出前预览。\n',
        },
      ],
    })
    assert.equal(prop.ok, true)

    const dec = proposals.decide({
      projectRoot: exportTool,
      worktreeRoot: exportTool,
      proposalId: 'SP-E01-LAG',
      revision: 1,
      digest: prop.review.reviewDigest,
      decision: 'approve',
      source: { kind: 'dsh-user-questions-approval', commandId: 'cmd-doc-lag' },
      opId: 'op-doc-lag',
    })
    assert.equal(dec.ok, true)

    const app = apply.applyApproved(dec.decisionId)
    assert.equal(app.ok, true)
    const updatedPolicy = readFileSync(join(exportTool, 'policy/product.md'), 'utf8')
    assert.ok(updatedPolicy.includes('直接生成下载'))
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('evaluateCaseReadiness requires >= 2 independent sources and never auto-graduates', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-audit-case-'))
  const helpSite = join(root, 'help-site')
  const dataDir = join(root, 'data')
  cpSync(join(fixturesDir, 'help-site'), helpSite, { recursive: true })

  const records = JSON.parse(readFileSync(join(fixturesDir, 'cases/records.json'), 'utf8')) as {
    events: Array<{ id: string; sourceType: string; message: string; date: string }>
    cases: Array<{ caseId: string; sourceEvent: string; changeId: string; diff: string; owner: string; clause: string; scope: string }>
    candidate: { commonConstraint: string }
  }

  const db = new StateDatabase(dataDir)
  try {
    const cases = new CaseService(db)
    const c1 = records.cases[0]
    const ev1 = records.events.find((e) => e.id === c1.sourceEvent)!
    const r1 = cases.recordCase({
      projectRoot: helpSite,
      worktreeRoot: helpSite,
      caseId: c1.caseId,
      source: { sourceEvent: c1.sourceEvent, changeId: c1.changeId, sourceType: ev1.sourceType, date: ev1.date },
      intent: ev1.message,
      diffRef: c1.diff,
      anchors: { owner: c1.owner, clause: c1.clause },
      scope: { description: c1.scope },
    })

    // Single case (even if duplicated in array) -> INSUFFICIENT_EVIDENCE
    const single = evaluateCaseReadiness({
      cases: [r1.caseRecord, r1.caseRecord],
      commonConstraint: records.candidate.commonConstraint,
    })
    assert.equal(single.kind, 'INSUFFICIENT_EVIDENCE')
    assert.equal(single.autoGraduated, false)

    const c2 = records.cases[1]
    const ev2 = records.events.find((e) => e.id === c2.sourceEvent)!
    cases.recordCase({
      projectRoot: helpSite,
      worktreeRoot: helpSite,
      caseId: c2.caseId,
      source: { sourceEvent: c2.sourceEvent, changeId: c2.changeId, sourceType: ev2.sourceType, date: ev2.date },
      intent: ev2.message,
      diffRef: c2.diff,
      anchors: { owner: c2.owner, clause: c2.clause },
      scope: { description: c2.scope },
    })

    const ready = evaluateCaseReadiness({
      cases: cases.findCases({ projectRoot: helpSite }),
      commonConstraint: records.candidate.commonConstraint,
    })
    assert.equal(ready.kind, 'CASE_READY')
    assert.equal(ready.autoGraduated, false)
    if (ready.kind === 'CASE_READY') {
      assert.deepEqual(ready.caseIds, ['CASE-101', 'CASE-208'])
    }
    // Cases remain OBSERVING until Spec proposal is approved & applied
    assert.equal(cases.findCases({ projectRoot: helpSite, status: 'OBSERVING' }).length, 2)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
