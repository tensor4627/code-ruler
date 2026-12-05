import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ArchiveService } from '../src/archives/service.ts'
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

test('one hotfix yields three authorization outcomes and DOC_LAG leaves applied policy evidence for re-audit', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-audit-hotfix-'))
  const exportTool = join(root, 'export-tool')
  const binding = { projectRoot: exportTool, worktreeRoot: exportTool }
  const policyPath = 'policy/product.md'
  const policyFile = join(exportTool, policyPath)
  const policyHeading = '# 导出行为\n\n## E-01 交互导出\n\n'
  const oldPolicy = `${policyHeading}所有者确认预览后才能下载报告。\n`
  const newPolicy = `${policyHeading}所有者选择导出后直接生成下载，无需预览。\n`
  const change: HotfixChangeRecord = {
    project: 'export-tool',
    worktree: 'main',
    baseline: 'preview-before-download',
    target: 'direct-download',
    observedAt: '2030-04-18T08:00:00Z',
    actor: 'maintainer',
    subject: '[hotfix] Download report immediately',
    path: 'src/export-flow.mjs',
    clause: 'E-01',
  }
  const permanent: AuthorizationEvidence = {
    id: 'DEC-A01',
    sourceType: 'product-decision',
    fixtureVerified: true,
    observedAt: '2030-04-17T08:00:00Z',
    role: 'maintainer',
    decision: '批准直接下载，无需预览',
    effect: 'approve_new_behavior',
    scope: '所有者交互导出',
    validFrom: '2030-04-17T08:00:00Z',
    validUntil: null,
  }
  const temporary: AuthorizationEvidence = {
    ...permanent,
    id: 'DEC-B01',
    decision: '仅用于应急恢复，长期行为后续再议',
    effect: 'temporary_emergency',
    validUntil: '2030-04-19T00:00:00Z',
  }
  const retained: AuthorizationEvidence = {
    ...permanent,
    id: 'DEC-C01',
    decision: '保留现有条款，不得跳过预览',
    effect: 'retain_existing_clause',
  }
  const exactScope = { targetObject: 'EX-17', operation: 'OP-71' }

  const db = new StateDatabase(join(root, 'data'))
  try {
    mkdirSync(join(exportTool, 'policy'), { recursive: true })
    writeFileSync(policyFile, oldPolicy, 'utf8')
    const cases = new CaseService(db)
    cases.recordCase({
      ...binding,
      caseId: 'CASE-X01',
      source: { sourceEvent: 'OBS-X01', changeId: 'OBS-X01', sourceType: 'synthetic-trusted-user-event' },
      intent: 'Limited exception',
      diffRef: 'none',
      anchors: { clause: change.clause },
      scope: exactScope,
    })
    const prec = cases.registerPrecedent({
      projectRoot: exportTool,
      precedentId: 'PREC-X01',
      caseIds: ['CASE-X01'],
      rulingText: 'Allow one report export without preview during the incident.',
      decisionSource: { kind: 'maintainer-ruling', ruling: 'EX-X01' },
      targetObject: exactScope.targetObject,
      allowedOperation: exactScope.operation,
      validFrom: '2030-04-10T08:00:00Z',
      validUntil: '2030-04-10T09:00:00Z',
      maxUses: 1,
    })

    const auditInput = { change, activePrecedents: [prec], ...exactScope }
    const outA = evaluateHotfixAudit({ ...auditInput, authorization: permanent })
    assert.equal(outA.kind, 'DOC_LAG')
    assert.equal(outA.nextRole, 'spec')
    assert.equal(outA.authorizationId, 'DEC-A01')
    assert.deepEqual(outA.anchors, ['src/export-flow.mjs#E-01'])
    assert.ok(outA.followUpChecks.some((check) => check.includes('re-audit')))
    assert.ok(outA.followUpChecks.some((check) => check.includes('baseline')))

    const outB = evaluateHotfixAudit({ ...auditInput, authorization: temporary })
    assert.equal(outB.kind, 'AMBIGUOUS')
    assert.equal(outB.nextRole, 'maintainer')

    const outC = evaluateHotfixAudit({ ...auditInput, authorization: retained })
    assert.equal(outC.kind, 'MODEL_DRIFT')
    assert.equal(outC.nextRole, 'dev')

    const exempt = evaluateHotfixAudit({
      ...auditInput,
      authorization: retained,
      observedAt: '2030-04-10T08:20:00Z',
    })
    assert.equal(exempt.kind, 'EXEMPT_BY_PRECEDENT')
    assert.equal(exempt.precedentId, 'PREC-X01')
    assert.equal(exempt.nextRole, 'none')

    const proposals = new ProposalService(db)
    const apply = new ApplyService(db)
    const prop = proposals.createProposal({
      ...binding,
      proposalId: 'SP-E01-LAG',
      title: 'Align E-01 with DEC-A01',
      rationale: 'Record DEC-A01 direct download decision in E-01',
      evidenceVersion: outA.authorizationId,
      changes: [{ path: policyPath, afterText: newPolicy }],
    })
    assert.equal(prop.ok, true)
    assert.equal(prop.review.state, 'pending_review')
    assert.equal(readFileSync(policyFile, 'utf8'), oldPolicy)

    const decisionSource = { kind: 'dsh-user-questions-approval', commandId: 'cmd-doc-lag' }
    const dec = proposals.decide({
      ...binding,
      proposalId: 'SP-E01-LAG',
      revision: 1,
      digest: prop.review.reviewDigest,
      decision: 'approve',
      source: decisionSource,
      opId: 'op-doc-lag',
    })
    assert.equal(dec.ok, true)
    assert.equal(readFileSync(policyFile, 'utf8'), oldPolicy)

    const app = apply.applyApproved(dec.decisionId)
    assert.equal(app.ok, true)
    assert.equal(app.filesWrittenCount, 1)
    assert.equal(readFileSync(policyFile, 'utf8'), newPolicy)

    // Drift re-audit can read the updated clause and trace it back to the approved decision.
    const evidence = new ArchiveService(db).getDocumentDetail(binding, policyPath)
    assert.ok(evidence)
    assert.equal(evidence.content, newPolicy)
    assert.equal(evidence.pendingProposalId, null)
    const [appliedRevision] = evidence.history
    assert.equal(appliedRevision.proposalId, 'SP-E01-LAG')
    assert.equal(appliedRevision.evidenceVersion, 'DEC-A01')
    assert.equal(appliedRevision.state, 'applied')
    assert.equal(appliedRevision.decision, 'approve')
    assert.equal(appliedRevision.applyStatus, 'applied')
    assert.deepEqual(appliedRevision.decisionSource, decisionSource)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('case readiness requires two independent sources and leaves both cases observing', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-audit-case-'))
  const binding = { projectRoot: root, worktreeRoot: root }
  const commonConstraint = 'Require an editorial review after changing a help article.'
  const db = new StateDatabase(join(root, 'data'))
  try {
    const cases = new CaseService(db)
    const { caseRecord: first } = cases.recordCase({
      ...binding,
      caseId: 'CASE-101',
      source: { sourceEvent: 'ISSUE-101', changeId: 'CH-101', sourceType: 'issue' },
      intent: 'A corrected help article was published before review.',
      diffRef: 'docs/help/login.md',
      anchors: { clause: 'EDITORIAL-01' },
      scope: { operation: 'correct-article' },
    })
    const single = evaluateCaseReadiness({
      cases: [first, first],
      commonConstraint,
    })
    assert.equal(single.kind, 'INSUFFICIENT_EVIDENCE')
    assert.equal(single.distinctSourceCount, 1)
    assert.equal(single.autoGraduated, false)

    const { caseRecord: second } = cases.recordCase({
      ...binding,
      caseId: 'CASE-208',
      source: { sourceEvent: 'PR-208', changeId: 'CH-208', sourceType: 'pull-request' },
      intent: 'A translated help article bypassed editorial review.',
      diffRef: 'docs/help/billing.md',
      anchors: { clause: 'EDITORIAL-01' },
      scope: { operation: 'translate-article' },
    })
    const ready = evaluateCaseReadiness({
      cases: cases.findCases({ projectRoot: root }),
      commonConstraint,
    })
    assert.equal(ready.kind, 'CASE_READY')
    assert.equal(ready.nextRole, 'spec')
    assert.equal(ready.commonConstraint, commonConstraint)
    assert.equal(ready.autoGraduated, false)
    assert.deepEqual(new Set(ready.caseIds), new Set([first.caseId, second.caseId]))
    assert.deepEqual(new Set(ready.sourceKeys), new Set([first.sourceKey, second.sourceKey]))
    assert.equal(cases.findCases({ projectRoot: root, status: 'OBSERVING' }).length, 2)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
