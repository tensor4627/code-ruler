import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CaseService } from '../src/cases/service.ts'
import { ApplyService } from '../src/proposals/apply.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'

test('cases deduplicate by source and only graduate after the approved proposal is applied', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-cases-'))
  const helpSite = join(root, 'help-site')
  const db = new StateDatabase(join(root, 'data'))
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  const editorPath = 'handbook/editorial.md'
  const before = '# Editorial policy\n\n- H-01: State the consequence of irreversible actions.\n'
  const after = `${before}- H-02: Explain how to cancel and what data remains after cancellation.\n`
  mkdirSync(join(helpSite, 'handbook'), { recursive: true })
  writeFileSync(join(helpSite, editorPath), before, 'utf8')

  const binding = { projectRoot: helpSite, worktreeRoot: helpSite }
  const cases = new CaseService(db)
  const proposals = new ProposalService(db)
  const observations = [
    {
      caseId: 'CASE-101',
      sourceEvent: 'USR-101',
      changeId: 'HELP-A11',
      owner: 'pages/delete.md',
      intent: 'Clarify how to cancel account deletion and what data is retained.',
    },
    {
      caseId: 'CASE-208',
      sourceEvent: 'USR-208',
      changeId: 'HELP-B12',
      owner: 'pages/close-workspace.md',
      intent: 'Clarify how to cancel workspace closure and what data is retained.',
    },
  ]
  const records = observations.map(({ caseId, sourceEvent, changeId, owner, intent }) => ({
    ...binding,
    caseId,
    source: { sourceEvent, changeId, sourceType: 'synthetic-trusted-user-event' },
    intent,
    diffRef: `${changeId}.patch`,
    anchors: { owner, clause: 'H-01' },
    scope: { description: 'Help pages for irreversible actions' },
  }))
  const imported = records.map((record) => {
    const result = cases.recordCase(record)
    assert.equal(result.deduplicated, false)
    assert.equal(result.caseRecord.status, 'OBSERVING')
    return result.caseRecord
  })

  const duplicate = cases.recordCase({
    ...records[0],
    caseId: 'CASE-DUP-IGNORED',
    intent: 'A repeated import with different wording',
  })
  assert.equal(duplicate.deduplicated, true)
  assert.deepEqual(duplicate.caseRecord, imported[0])
  const caseIds = observations.map(({ caseId }) => caseId)
  assert.deepEqual(cases.findCases({ projectRoot: helpSite }).map(({ caseId }) => caseId).sort(), caseIds)

  const proposalId = 'SP-H02'
  const created = proposals.createProposal({
    ...binding,
    proposalId,
    title: 'Add cancellation guidance to H-02',
    rationale: 'Two independent support requests describe the same missing guidance',
    evidenceVersion: 'cases-101-208',
    changes: [{ path: editorPath, afterText: after }],
  })
  assert.ok(created.ok)

  const graduate = { ...binding, caseIds, proposalId, revision: 1, clauseRef: 'H-02' }
  assert.equal(cases.markGraduated(graduate).ok, false)
  const decision = proposals.decide({
    ...binding,
    proposalId,
    revision: 1,
    digest: created.review.reviewDigest,
    decision: 'approve',
    source: { actor: 'maintainer', channel: 'test' },
    opId: 'op-h02',
  })
  assert.ok(decision.ok)

  assert.equal(cases.markGraduated(graduate).ok, false)
  assert.deepEqual(cases.findCasesByGraduatedClause(helpSite, 'H-02'), [])
  assert.equal(readFileSync(join(helpSite, editorPath), 'utf8'), before)
  assert.equal(new ApplyService(db).applyApproved(decision.decisionId).ok, true)
  assert.equal(readFileSync(join(helpSite, editorPath), 'utf8'), after)

  const graduated = cases.markGraduated(graduate)
  assert.ok(graduated.ok)
  const expectedCases = imported.map((record) => ({
    ...record,
    status: 'GRADUATED',
    graduatedProposalId: proposalId,
    graduatedRevisionId: created.review.revisionId,
    graduatedRevision: 1,
    graduatedDigest: created.review.reviewDigest,
    graduatedDecisionId: decision.decisionId,
    graduatedClauseRef: 'H-02',
  }))
  assert.deepEqual(graduated.graduatedCases, expectedCases)
  const traced = cases.findCasesByGraduatedClause(helpSite, 'H-02')
  assert.deepEqual(traced.sort((first, second) => first.caseId.localeCompare(second.caseId)), expectedCases)
})

test('a scoped precedent checks target, operation, time window, and remaining uses, and can be revoked', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-prec-'))
  const exportTool = join(root, 'export-tool')
  const db = new StateDatabase(join(root, 'data'))
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  mkdirSync(exportTool)

  const cases = new CaseService(db)
  const precedent = {
    projectRoot: exportTool,
    precedentId: 'PREC-X01',
    caseIds: ['CASE-X01'],
    rulingText: 'Permit one export of EX-17 in the specified window.',
    decisionSource: { actor: 'maintainer', channel: 'test' },
    targetObject: 'EX-17',
    allowedOperation: 'OP-71',
    validFrom: '2030-04-10T00:00:00Z',
    validUntil: '2030-04-12T00:00:00Z',
    maxUses: 1,
  }
  cases.recordCase({
    projectRoot: exportTool,
    worktreeRoot: exportTool,
    caseId: 'CASE-X01',
    source: { sourceEvent: 'OBS-X01', changeId: 'EX-17', sourceType: 'synthetic-trusted-user-event' },
    intent: 'Permit one export of EX-17',
    diffRef: 'none',
    anchors: { clause: 'EX-01' },
    scope: { reportId: precedent.targetObject, operationId: precedent.allowedOperation, maxUses: precedent.maxUses },
  })
  cases.registerPrecedent(precedent)
  assert.deepEqual(cases.findCases({ projectRoot: exportTool, status: 'EXEMPT' }).map(({ caseId }) => caseId), ['CASE-X01'])

  const matching = { projectRoot: exportTool, targetObject: 'EX-17', operation: 'OP-71', at: '2030-04-11T00:00:00Z' }
  const queryCases = [
    { filter: 'all conditions match', query: { ...matching, priorUses: 0 }, expected: ['PREC-X01'] },
    { filter: 'different target', query: { ...matching, targetObject: 'EX-18' }, expected: [] },
    { filter: 'different operation', query: { ...matching, operation: 'OP-72' }, expected: [] },
    { filter: 'expired validity window', query: { ...matching, at: '2030-04-13T00:00:00Z' }, expected: [] },
    { filter: 'reported usage exhausted', query: { ...matching, priorUses: 1 }, expected: [] },
  ]
  for (const { filter, query, expected } of queryCases) {
    assert.deepEqual(cases.findPrecedents(query).map(({ precedentId }) => precedentId), expected, filter)
  }

  const consumed = cases.recordPrecedentUse(exportTool, 'PREC-X01')
  assert.ok(consumed.ok)
  assert.equal(consumed.precedent.usedCount, 1)
  const exhausted = cases.recordPrecedentUse(exportTool, 'PREC-X01')
  assert.equal(exhausted.ok, false)
  assert.equal(exhausted.kind, 'exhausted')
  assert.deepEqual(cases.findPrecedents(matching), [])

  cases.registerPrecedent({ ...precedent, precedentId: 'PREC-X02', rulingText: 'Temporary multi-use exception', maxUses: 5 })
  assert.deepEqual(cases.findPrecedents(matching).map(({ precedentId }) => precedentId), ['PREC-X02'])
  const revoked = cases.revokePrecedent(exportTool, 'PREC-X02')
  assert.ok(revoked.ok)
  assert.equal(revoked.precedent.revoked, true)
  assert.deepEqual(cases.findPrecedents(matching), [])
  const useRevoked = cases.recordPrecedentUse(exportTool, 'PREC-X02')
  assert.equal(useRevoked.ok, false)
  assert.equal(useRevoked.kind, 'revoked')
})
