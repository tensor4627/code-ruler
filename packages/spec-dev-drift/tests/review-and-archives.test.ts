import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { ArchiveService } from '../src/archives/service.ts'
import { CaseService } from '../src/cases/service.ts'
import type {
  DshHttpIncomingRequest,
  DshHttpServerResponse,
  DshPluginContext,
} from '../src/host/dsh-types.ts'
import {
  CODE_RULER_ARCHIVES_PATH,
  CODE_RULER_ARCHIVES_PRECEDENT_PATH,
  CODE_RULER_ARCHIVES_SAVE_PATH,
  CODE_RULER_REVIEWS_ACTION_PATH,
  CODE_RULER_REVIEWS_ANNOTATE_PATH,
  CODE_RULER_REVIEWS_PATH,
  registerCodeRulerHttpApi,
} from '../src/host/http-api.ts'
import { HunkReviewService, reconstructSelectedFileText } from '../src/proposals/hunk-review.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { StateDatabase } from '../src/storage/db.ts'

async function callRoute(
  routes: Map<string, (req: any, res: any) => any>,
  urlPath: string,
  method: 'GET' | 'POST',
  body?: unknown,
  authOk = true,
): Promise<{ readonly status: number; readonly json: any }> {
  const exactPath = urlPath.split('?')[0]
  const handler = routes.get(exactPath)
  assert.ok(handler, `Missing route ${exactPath}`)
  const str = body === undefined ? '' : JSON.stringify(body)
  const req = Object.assign(Readable.from(str ? [Buffer.from(str, 'utf8')] : []), {
    method,
    url: urlPath,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(authOk ? { 'x-auth': 'ok' } : {}),
    },
  }) as unknown as DshHttpIncomingRequest & AsyncIterable<Buffer>

  let statusCode = 200
  let out = ''
  const res: DshHttpServerResponse = {
    get statusCode() {
      return statusCode
    },
    set statusCode(c: number) {
      statusCode = c
    },
    setHeader() {},
    end(chunk?: string | Uint8Array) {
      if (chunk) out += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    },
  }
  await handler(req, res)
  return { status: statusCode, json: out ? JSON.parse(out) : null }
}

test('reconstructSelectedFileText preserves exact bytes across partial cherry-picks, CRLF, no-EOF newline, add, and delete', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-hunk-recon-'))
  const db = new StateDatabase(join(root, 'db'))
  const wt = join(root, 'wt')
  mkdirSync(wt, { recursive: true })
  try {
    const proposals = new ProposalService(db)
    const beforeDoc = [
      '# Spec Header',
      '',
      'line 1 old',
      'line 2 keep',
      'line 3 keep',
      'line 4 keep',
      'line 5 keep',
      'line 6 keep',
      'line 7 keep',
      'line 8 keep',
      'line 9 keep',
      'line 10 old',
      'line 11 keep',
      'line 12 keep',
      'line 13 keep',
      'line 14 keep',
      'line 15 keep',
      'line 16 keep',
      'line 17 keep',
      'line 18 keep',
      'line 19 old',
    ].join('\r\n') // Notice CRLF + no trailing newline

    const afterDoc = [
      '# Spec Header',
      '',
      'line 1 NEW_A',
      'line 2 keep',
      'line 3 keep',
      'line 4 keep',
      'line 5 keep',
      'line 6 keep',
      'line 7 keep',
      'line 8 keep',
      'line 9 keep',
      'line 10 NEW_B',
      'line 11 keep',
      'line 12 keep',
      'line 13 keep',
      'line 14 keep',
      'line 15 keep',
      'line 16 keep',
      'line 17 keep',
      'line 18 keep',
      'line 19 NEW_C\n',
    ].join('\r\n')

    writeFileSync(join(wt, 'multi.md'), beforeDoc, 'utf8')
    const created = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-MULTI',
      title: 'Three separated hunks',
      rationale: 'Test partial reconstruction',
      evidenceVersion: 'ev-1',
      changes: [{ path: 'multi.md', afterText: afterDoc }],
    })
    assert.equal(created.ok, true)
    const file = created.review.files[0]
    assert.equal(file.hunks.length, 3)

    // All hunks selected -> byte-for-byte identical to afterDoc
    const allRes = reconstructSelectedFileText(file, new Set([0, 1, 2]))
    assert.equal(allRes.ok, true)
    if (allRes.ok) {
      assert.equal(allRes.changed, true)
      assert.equal(allRes.afterText, afterDoc)
    }

    // Only hunk 0 and hunk 2 selected -> hunk 1 keeps 'line 10 old'
    const partialRes = reconstructSelectedFileText(file, new Set([0, 2]))
    assert.equal(partialRes.ok, true)
    if (partialRes.ok) {
      assert.equal(partialRes.changed, true)
      assert.match(partialRes.afterText!, /line 1 NEW_A/)
      assert.match(partialRes.afterText!, /line 10 old/)
      assert.doesNotMatch(partialRes.afterText!, /line 10 NEW_B/)
      assert.match(partialRes.afterText!, /line 19 NEW_C/)
    }

    // Tampered hunk line must fail closed with hunk_mismatch
    const tampered = {
      ...file,
      hunks: [
        {
          ...file.hunks[0],
          lines: file.hunks[0].lines.map((l) =>
            l.kind === 'del' ? { ...l, content: 'TAMPERED_CONTENT' } : l,
          ),
        },
      ],
    }
    const badRes = reconstructSelectedFileText(tampered, new Set([0]))
    assert.equal(badRes.ok, false)
    if (!badRes.ok) {
      assert.equal(badRes.kind, 'hunk_mismatch')
    }
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('HunkReviewService supports Word-style annotations, partial hunk approval + rebase, and return_to_spec', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-hunk-svc-'))
  const db = new StateDatabase(join(root, 'db'))
  const wt = join(root, 'wt')
  mkdirSync(join(wt, 'specs'), { recursive: true })
  try {
    const initialSpec = [
      '# Software Spec',
      'REQ-1: initial',
      'pad1',
      'pad2',
      'pad3',
      'pad4',
      'pad5',
      'pad6',
      'pad7',
      'pad8',
      'REQ-2: initial',
      'end',
      '',
    ].join('\n')
    const proposedSpec = initialSpec
      .replace('REQ-1: initial', 'REQ-1: approved-first')
      .replace('REQ-2: initial', 'REQ-2: needs-wording-fix')

    writeFileSync(join(wt, 'specs', 'app.md'), initialSpec, 'utf8')
    const binding = { projectRoot: wt, worktreeRoot: wt }
    const proposals = new ProposalService(db)
    const revSvc = new HunkReviewService(db)

    const p = proposals.createProposal({
      ...binding,
      proposalId: 'SP-SPEC-1',
      title: 'Update REQ-1 & REQ-2',
      rationale: 'Tighten contracts',
      evidenceVersion: 'ev-rev-1',
      changes: [{ path: 'specs/app.md', afterText: proposedSpec }],
      requestReviewNow: true,
    })
    assert.equal(p.ok, true)
    assert.equal(p.review.files[0].hunks.length, 2)

    // Add annotation on hunk 0 (will be resolved) and hunk 1 (will migrate to rev 2!)
    const a0 = revSvc.addAnnotation(binding, {
      proposalId: 'SP-SPEC-1',
      revision: 1,
      filePath: 'specs/app.md',
      hunkIndex: 0,
      lineSide: 'new',
      lineNumber: 2,
      quote: 'REQ-1: approved-first',
      comment: 'Looks good to ship now.',
    })
    const a1 = revSvc.addAnnotation(binding, {
      proposalId: 'SP-SPEC-1',
      revision: 1,
      filePath: 'specs/app.md',
      hunkIndex: 1,
      lineSide: 'new',
      lineNumber: 11,
      quote: 'REQ-2: needs-wording-fix',
      comment: 'Clarify error code 422 here.',
    })
    assert.ok(a0.annotationId && a1.annotationId)
    revSvc.updateAnnotation(a1.annotationId, 'Clarify HTTP 422 JSON error schema.')

    // Approve ONLY hunk #0!
    const partRes = revSvc.approveSelectedHunks(binding, {
      proposalId: 'SP-SPEC-1',
      revision: 1,
      digest: p.review.reviewDigest,
      selectedHunks: [{ path: 'specs/app.md', hunkIndex: 0 }],
      sessionId: 'sess-ui-1',
    })
    assert.equal(partRes.ok, true)
    if (partRes.ok) {
      assert.equal(partRes.mode, 'approve_selected')
      assert.equal(partRes.appliedHunkCount, 1)
      assert.equal(partRes.remainingHunkCount, 1)
      assert.ok(partRes.review)
      assert.equal(partRes.review.revision, 2)
      assert.equal(partRes.review.files[0].hunks.length, 1)
      // Migrated annotation now lives on rev 2 with remapped hunkIndex = 0!
      assert.equal(partRes.annotations.length, 1)
      assert.equal(partRes.annotations[0].hunkIndex, 0)
      assert.equal(partRes.annotations[0].status, 'open')
      assert.equal(partRes.annotations[0].comment, 'Clarify HTTP 422 JSON error schema.')
    }

    // Verify disk has REQ-1 updated and REQ-2 untouched!
    const diskMid = readFileSync(join(wt, 'specs', 'app.md'), 'utf8')
    assert.match(diskMid, /REQ-1: approved-first/)
    assert.match(diskMid, /REQ-2: initial/)

    // Now return the remaining rebased revision 2 with its migrated annotation to Spec!
    const v2 = proposals.getReview({ ...binding, proposalId: 'SP-SPEC-1', revision: 2 })!
    const retRes = revSvc.returnWithAnnotations(binding, {
      proposalId: 'SP-SPEC-1',
      revision: 2,
      digest: v2.reviewDigest,
      generalComment: '请按批注调整 REQ-2 后重新提交。',
      sessionId: 'sess-ui-1',
    })
    assert.equal(retRes.ok, true)
    if (retRes.ok) {
      assert.equal(retRes.annotationCount, 1)
      assert.match(retRes.revisionPrompt, /SP-SPEC-1@2/)
      assert.match(retRes.revisionPrompt, /Clarify HTTP 422 JSON error schema\./)
      assert.equal(retRes.review?.state, 'returned')
      assert.equal(retRes.annotations[0].status, 'submitted')
    }
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('ArchiveService discovers categorized governance files, parses clause outlines, traces history, saves proposals, and updates precedents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-archives-'))
  const db = new StateDatabase(join(root, 'db'))
  const wt = join(root, 'wt')
  mkdirSync(join(wt, 'specs'), { recursive: true })
  mkdirSync(join(wt, 'docs'), { recursive: true })
  mkdirSync(join(wt, '.dsh'), { recursive: true })
  try {
    writeFileSync(
      join(wt, '.dsh', 'spec-dev-drift.json'),
      JSON.stringify({
        schemaVersion: 1,
        specFiles: ['specs/software-spec.md', 'docs/dev-standards.md'],
        approval: { requiredFor: ['specs/software-spec.md'] },
        auditOn: ['spec-meaning-change'],
        verification: [],
      }),
      'utf8',
    )
    writeFileSync(
      join(wt, 'specs', 'software-spec.md'),
      '# 软件核心规范\n\n## §1 总览\n\n### REQ-01 登录鉴权\n必须校验签名。\n',
      'utf8',
    )
    writeFileSync(
      join(wt, 'docs', 'dev-standards.md'),
      '# 开发规范\n\n## DEV-01 错误处理\n不得吞掉异常。\n',
      'utf8',
    )
    writeFileSync(
      join(wt, 'docs', 'precedents.md'),
      '# 判例法文档\n\n## PREC-01 临时白名单\n记录历次例外裁决。\n',
      'utf8',
    )

    const cases = new CaseService(db)
    cases.recordCase({
      projectRoot: wt,
      worktreeRoot: wt,
      caseId: 'CASE-ARC-1',
      source: { sourceEvent: 'git', changeId: 'c1', sourceType: 'pr' },
      intent: 'Emergency token TTL adjustment',
      diffRef: 'specs/software-spec.md#L3',
      anchors: { file: 'specs/software-spec.md', line: 3 },
      scope: {},
    })
    cases.registerPrecedent({
      projectRoot: wt,
      precedentId: 'PREC-ARC-1',
      caseIds: ['CASE-ARC-1'],
      rulingText: 'Allow 1-time hotfix exception for token TTL.',
      decisionSource: { actor: 'maintainer' },
      targetObject: 'specs/software-spec.md',
      allowedOperation: 'ttl_override',
      validFrom: '2025-01-01T00:00:00.000Z',
      validUntil: '2035-01-01T00:00:00.000Z',
      maxUses: 2,
    })

    const routes = new Map<string, (req: any, res: any) => any>()
    const ctx: DshPluginContext = {
      commands: { register: () => () => {} },
      webServer: {
        register: (route) => {
          routes.set(route.path, route.handler)
          return () => routes.delete(route.path)
        },
      },
      connection: {
        requestRejection: (req) => (req.headers['x-auth'] === 'ok' ? undefined : 401),
      },
    }
    const dispose = registerCodeRulerHttpApi(ctx, () => db)

    // 1. Auth check
    const unauth = await callRoute(routes, CODE_RULER_ARCHIVES_PATH, 'GET', undefined, false)
    assert.equal(unauth.status, 401)

    // 2. GET /code-ruler/archives lists categorized documents, cases & precedents
    const arcList = await callRoute(
      routes,
      `${CODE_RULER_ARCHIVES_PATH}?projectRoot=${encodeURIComponent(wt)}&path=${encodeURIComponent('specs/software-spec.md')}`,
      'GET',
    )
    assert.equal(arcList.status, 200)
    const cats = new Map<string, string>(
      arcList.json.documents.map((d: any) => [d.path, d.category]),
    )
    assert.equal(cats.get('specs/software-spec.md'), 'software_spec')
    assert.equal(cats.get('docs/dev-standards.md'), 'dev_spec')
    assert.equal(cats.get('docs/precedents.md'), 'precedent_doc')
    assert.equal(arcList.json.precedents.length, 1)
    assert.equal(arcList.json.cases.length, 1)
    assert.equal(arcList.json.activeDocument.protected, true)
    assert.equal(arcList.json.activeDocument.outline.length, 3)
    assert.equal(arcList.json.activeDocument.outline[1].clauseId, '§1')
    assert.equal(arcList.json.activeDocument.outline[2].clauseId, 'REQ-01')

    // 3. POST /code-ruler/archives/save in propose mode -> creates pending_review proposal without mutating disk
    const savePropose = await callRoute(routes, CODE_RULER_ARCHIVES_SAVE_PATH, 'POST', {
      projectRoot: wt,
      path: 'specs/software-spec.md',
      content: '# 软件核心规范\n\n## §1 登录鉴权 REQ-01\n必须校验签名与时间戳。\n',
      rationale: '补充时间戳防重放约束',
      mode: 'propose',
    })
    assert.equal(savePropose.status, 200)
    assert.equal(savePropose.json.mode, 'propose')
    assert.match(readFileSync(join(wt, 'specs', 'software-spec.md'), 'utf8'), /必须校验签名。\n/)

    // 4. Approve that proposal via /code-ruler/reviews/action -> appears in document history!
    const revGet = await callRoute(
      routes,
      `${CODE_RULER_REVIEWS_PATH}?projectRoot=${encodeURIComponent(wt)}`,
      'GET',
    )
    assert.equal(revGet.status, 200)
    assert.equal(revGet.json.activeReview.proposalId, savePropose.json.proposalId)

    const revApp = await callRoute(routes, CODE_RULER_REVIEWS_ACTION_PATH, 'POST', {
      projectRoot: wt,
      action: 'approve_all',
      proposalId: revGet.json.activeReview.proposalId,
      revision: revGet.json.activeReview.revision,
      digest: revGet.json.activeReview.reviewDigest,
    })
    assert.equal(revApp.status, 200)
    assert.match(readFileSync(join(wt, 'specs', 'software-spec.md'), 'utf8'), /必须校验签名与时间戳/)

    // Direct apply mode creates audit trail immediately
    const saveApply = await callRoute(routes, CODE_RULER_ARCHIVES_SAVE_PATH, 'POST', {
      projectRoot: wt,
      path: 'docs/custom-rule.md',
      category: 'dev_spec',
      content: '# 自定义工程准则\n',
      rationale: '新增工程档案',
      mode: 'apply_now',
      registerInSpecFiles: true,
      protectWithApproval: true,
    })
    assert.equal(saveApply.status, 200)
    assert.equal(saveApply.json.detail.history.length, 1)
    assert.equal(saveApply.json.detail.protected, true)

    // Annotate endpoint validation + CRUD
    const annAdd = await callRoute(routes, CODE_RULER_REVIEWS_ANNOTATE_PATH, 'POST', {
      projectRoot: wt,
      action: 'add',
      proposalId: savePropose.json.proposalId,
      revision: 1,
      filePath: 'specs/software-spec.md',
      comment: 'Historical note',
    })
    assert.equal(annAdd.status, 200)

    // Precedent update + revoke
    const precUpd = await callRoute(routes, CODE_RULER_ARCHIVES_PRECEDENT_PATH, 'POST', {
      projectRoot: wt,
      precedentId: 'PREC-ARC-1',
      action: 'update_ruling',
      rulingText: 'Updated precedent ruling text',
    })
    assert.equal(precUpd.status, 200)
    assert.equal(precUpd.json.precedent.rulingText, 'Updated precedent ruling text')

    const precRev = await callRoute(routes, CODE_RULER_ARCHIVES_PRECEDENT_PATH, 'POST', {
      projectRoot: wt,
      precedentId: 'PREC-ARC-1',
      action: 'revoke',
    })
    assert.equal(precRev.status, 200)
    assert.equal(precRev.json.precedent.revoked, true)

    const archives = new ArchiveService(db)
    const refreshedDoc = archives.getDocumentDetail({ projectRoot: wt, worktreeRoot: wt }, 'specs/software-spec.md')
    assert.equal(refreshedDoc?.history.length, 1)
    assert.equal(refreshedDoc?.history[0].applyStatus, 'applied')

    dispose()
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
