import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CaseService } from '../src/cases/service.ts'
import { ApplyService } from '../src/proposals/apply.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const fixturesDir = join(repoRoot, 'handoff/spec-dev-drift-plan-r2/fixtures')

test('cases deduplicate by source and only graduate after approved proposal is applied (bidirectional lookup)', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-cases-'))
  const dataDir = join(root, 'data')
  const helpSite = join(root, 'help-site')
  cpSync(join(fixturesDir, 'help-site'), helpSite, { recursive: true })

  const records = JSON.parse(readFileSync(join(fixturesDir, 'cases/records.json'), 'utf8')) as {
    events: Array<{ id: string; sourceType: string; scope: string; message: string; date: string }>
    cases: Array<{
      caseId: string
      sourceEvent: string
      changeId: string
      diff: string
      owner: string
      clause: string
      scope: string
    }>
    duplicateImport: { caseId: string; sourceEvent: string; changeId: string }
    candidate: { targetClause: string }
  }

  const db = new StateDatabase(dataDir)
  const cases = new CaseService(db)
  const proposals = new ProposalService(db)
  const apply = new ApplyService(db)

  try {
    for (const c of records.cases) {
      const ev = records.events.find((e) => e.id === c.sourceEvent)!
      const rec = cases.recordCase({
        projectRoot: helpSite,
        worktreeRoot: helpSite,
        caseId: c.caseId,
        source: {
          sourceEvent: c.sourceEvent,
          changeId: c.changeId,
          sourceType: ev.sourceType,
          date: ev.date,
        },
        intent: ev.message,
        diffRef: c.diff,
        anchors: { owner: c.owner, clause: c.clause },
        scope: { description: c.scope },
      })
      assert.equal(rec.deduplicated, false)
      assert.equal(rec.caseRecord.status, 'OBSERVING')
    }

    // Duplicate import of USR-101 + HELP-A11 must deduplicate
    const dup = cases.recordCase({
      projectRoot: helpSite,
      worktreeRoot: helpSite,
      caseId: 'CASE-DUP-IGNORED',
      source: {
        sourceEvent: records.duplicateImport.sourceEvent,
        changeId: records.duplicateImport.changeId,
        sourceType: 'synthetic-trusted-user-event',
      },
      intent: 'duplicate',
      diffRef: 'case-a.patch',
      anchors: { owner: 'pages/delete.md', clause: 'H-01' },
      scope: { description: 'dup' },
    })
    assert.equal(dup.deduplicated, true)
    assert.equal(dup.caseRecord.caseId, 'CASE-101')
    assert.equal(cases.findCases({ projectRoot: helpSite }).length, 2)

    // Create proposal adding H-02 to handbook/editorial.md
    const existingEditorial = readFileSync(join(helpSite, 'handbook/editorial.md'), 'utf8')
    const prop = proposals.createProposal({
      projectRoot: helpSite,
      worktreeRoot: helpSite,
      proposalId: 'SP-H02',
      title: 'Add H-02 rule from CASE-101 and CASE-208',
      rationale: 'Graduating common constraint across irreversible pages',
      evidenceVersion: 'cases-101-208',
      changes: [
        {
          path: 'handbook/editorial.md',
          afterText: `${existingEditorial.trimEnd()}\n- H-02：不可逆操作的帮助页必须说明取消入口和取消后保留的数据。\n`,
        },
      ],
    })
    assert.equal(prop.ok, true)

    // Cannot graduate before applied
    const beforeApprove = cases.markGraduated({
      projectRoot: helpSite,
      caseIds: ['CASE-101', 'CASE-208'],
      proposalId: 'SP-H02',
      revision: 1,
      clauseRef: records.candidate.targetClause,
    })
    assert.equal(beforeApprove.ok, false)

    const dec = proposals.decide({
      projectRoot: helpSite,
      worktreeRoot: helpSite,
      proposalId: 'SP-H02',
      revision: 1,
      digest: prop.review.reviewDigest,
      decision: 'approve',
      source: { actor: 'maintainer', channel: 'test' },
      opId: 'op-h02',
    })
    assert.equal(dec.ok, true)

    // Still cannot graduate when only approved, not yet applied
    const beforeApply = cases.markGraduated({
      projectRoot: helpSite,
      caseIds: ['CASE-101', 'CASE-208'],
      proposalId: 'SP-H02',
      revision: 1,
      clauseRef: records.candidate.targetClause,
    })
    assert.equal(beforeApply.ok, false)

    const applied = apply.applyApproved(dec.decisionId)
    assert.equal(applied.ok, true)

    const grad = cases.markGraduated({
      projectRoot: helpSite,
      caseIds: ['CASE-101', 'CASE-208'],
      proposalId: 'SP-H02',
      revision: 1,
      clauseRef: records.candidate.targetClause,
    })
    assert.equal(grad.ok, true)
    assert.equal(grad.graduatedCases.length, 2)
    assert.equal(grad.graduatedCases[0].graduatedDigest, prop.review.reviewDigest)
    assert.equal(grad.graduatedCases[0].graduatedDecisionId, dec.decisionId)

    // Reverse lookup from clause H-02 back to original cases
    const traced = cases.findCasesByGraduatedClause(helpSite, 'H-02')
    assert.deepEqual(
      traced.map((c) => c.caseId),
      ['CASE-101', 'CASE-208'],
    )
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('limited-exception.json five queries match PREC-X01 on first query only', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-prec-'))
  const dataDir = join(root, 'data')
  const exportTool = join(root, 'export-tool')
  cpSync(join(fixturesDir, 'export-tool'), exportTool, { recursive: true })

  const fixture = JSON.parse(readFileSync(join(fixturesDir, 'cases/limited-exception.json'), 'utf8')) as {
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
    queries: Array<{
      reportId: string
      operationId: string
      at: string
      priorUses: number
      applies: boolean
    }>
  }

  const db = new StateDatabase(dataDir)
  const cases = new CaseService(db)

  try {
    cases.recordCase({
      projectRoot: exportTool,
      worktreeRoot: exportTool,
      caseId: fixture.caseId,
      source: { sourceEvent: 'OBS-X01', changeId: 'OBS-X01', sourceType: 'synthetic-trusted-user-event' },
      intent: 'Limited exception for EX-17',
      diffRef: 'none',
      anchors: { clause: fixture.clause },
      scope: fixture.precedent.scope,
    })

    cases.registerPrecedent({
      projectRoot: exportTool,
      precedentId: fixture.precedent.precedentId,
      caseIds: fixture.precedent.caseIds,
      rulingText: fixture.decision.text,
      decisionSource: fixture.decision,
      targetObject: fixture.precedent.scope.reportId,
      allowedOperation: fixture.precedent.scope.operationId,
      validFrom: fixture.precedent.validFrom,
      validUntil: fixture.precedent.validUntil,
      maxUses: fixture.precedent.scope.maxUses,
      revoked: fixture.precedent.revoked,
    })

    const exemptCases = cases.findCases({ projectRoot: exportTool, status: 'EXEMPT' })
    assert.equal(exemptCases.length, 1)

    fixture.queries.forEach((q, idx) => {
      const matched = cases.findPrecedents({
        projectRoot: exportTool,
        targetObject: q.reportId,
        operation: q.operationId,
        at: q.at,
        priorUses: q.priorUses,
      })
      if (q.applies) {
        assert.equal(idx, 0)
        assert.deepEqual(matched.map((m) => m.precedentId), ['PREC-X01'])
      } else {
        assert.deepEqual(matched, [], `Query ${idx} should not match PREC-X01`)
      }
    })

    // Consuming precedent once exhausts maxUses (1) and subsequent lookup/use fails
    const use1 = cases.recordPrecedentUse(exportTool, 'PREC-X01')
    assert.equal(use1.ok, true)
    if (use1.ok) assert.equal(use1.precedent.usedCount, 1)

    const use2 = cases.recordPrecedentUse(exportTool, 'PREC-X01')
    assert.equal(use2.ok, false)
    if (!use2.ok) assert.equal(use2.kind, 'exhausted')

    assert.deepEqual(
      cases.findPrecedents({
        projectRoot: exportTool,
        targetObject: fixture.queries[0].reportId,
        operation: fixture.queries[0].operationId,
        at: fixture.queries[0].at,
      }),
      [],
    )

    // Register a multi-use precedent and revoke it
    cases.registerPrecedent({
      projectRoot: exportTool,
      precedentId: 'PREC-X02',
      caseIds: [fixture.caseId],
      rulingText: 'Temporary multi-use',
      decisionSource: fixture.decision,
      targetObject: 'EX-17',
      allowedOperation: 'OP-71',
      validFrom: fixture.precedent.validFrom,
      validUntil: fixture.precedent.validUntil,
      maxUses: 5,
    })
    assert.equal(
      cases.findPrecedents({
        projectRoot: exportTool,
        targetObject: 'EX-17',
        operation: 'OP-71',
        at: fixture.queries[0].at,
      }).length,
      1,
    )
    const rev = cases.revokePrecedent(exportTool, 'PREC-X02')
    assert.equal(rev.ok, true)
    assert.equal(
      cases.findPrecedents({
        projectRoot: exportTool,
        targetObject: 'EX-17',
        operation: 'OP-71',
        at: fixture.queries[0].at,
      }).length,
      0,
    )
    const useRevoked = cases.recordPrecedentUse(exportTool, 'PREC-X02')
    assert.equal(useRevoked.ok, false)
    if (!useRevoked.ok) assert.equal(useRevoked.kind, 'revoked')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
