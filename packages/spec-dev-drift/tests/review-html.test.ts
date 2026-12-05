import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerSddCommand } from '../src/host/commands.ts'
import type { DshCommandDefinition } from '../src/host/dsh-types.ts'
import { TrustedApprovalAdapter } from '../src/host/trusted-approval.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { renderReviewHtml } from '../src/review/html-renderer.ts'
import { StateDatabase } from '../src/storage/db.ts'

test('review export writes escaped offline HTML inside the worktree, binds the exact digest, and leaves the decision untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdd-html-'))
  const wt = join(root, 'repo')
  const dataDir = join(root, 'data')
  mkdirSync(wt, { recursive: true })
  writeFileSync(join(wt, 'guide.md'), '# Guide\nOld line\n', 'utf8')

  const db = new StateDatabase(dataDir)
  try {
    const proposals = new ProposalService(db)
    const created = proposals.createProposal({
      projectRoot: wt,
      worktreeRoot: wt,
      proposalId: 'SP-HTML',
      title: 'Escape <script> & "quotes"',
      rationale: 'Verify XSS escaping & offline review',
      evidenceVersion: 'ev-html-1',
      changes: [
        {
          path: 'guide.md',
          afterText: '# Guide\nUse <script>alert(1)</script> & "safe" \'text\'\n',
        },
      ],
    })
    assert.equal(created.ok, true)

    const commands: DshCommandDefinition[] = []
    const ctx = {
      commands: {
        register(command: DshCommandDefinition) {
          commands.push(command)
          return () => {}
        },
      },
    }
    registerSddCommand(ctx, () => db, new TrustedApprovalAdapter())
    const runExport = (outPath?: string) => commands[0].handler({
      commandId: 'export-test',
      agent: { session: { header: { cwd: wt } } },
      rawInput: `review export SP-HTML@1${outPath ? ` ${outPath}` : ''}`,
      attachments: [],
      signal: new AbortController().signal,
    })

    const bad = await runExport('../outside.html')
    assert.equal(bad.kind, 'error')
    assert.equal(existsSync(join(root, 'outside.html')), false)

    const outHtml = join(realpathSync(wt), 'reviews', 'review.html')
    const exported = await runExport('reviews/review.html')
    assert.equal(exported.kind, 'success')
    assert.deepEqual(JSON.parse(exported.text!), {
      exported: outHtml,
      proposalId: 'SP-HTML',
      revision: 1,
      shortCode: created.review.shortCode,
      reviewDigest: created.review.reviewDigest,
    })
    const html = readFileSync(outHtml, 'utf8')
    assert.equal(html, renderReviewHtml(created.review))

    const defaultOut = await runExport()
    assert.equal(defaultOut.kind, 'success')
    assert.equal(readFileSync(join(dataDir, 'review-SP-HTML-r1.html'), 'utf8'), html)

    // Raw dangerous tag must never appear unescaped in body or embedded JSON
    assert.equal(html.includes('<script>alert(1)</script>'), false)
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;safe&quot; &#39;text&#39;'))
    assert.ok(html.includes(created.review.reviewDigest))
    assert.ok(html.includes(created.review.shortCode))
    assert.ok(html.includes(`/sdd review approve SP-HTML@1 ${created.review.shortCode}`))

    // Line numbers and markers appear
    assert.ok(html.includes('<td class="ln">2</td>'))
    assert.ok(html.includes('<td class="sig">+</td>'))

    // Zero external http/https resources
    assert.equal(/https?:\/\//i.test(html), false)

    // Exporting HTML creates no decision and preserves pending_review
    const reloaded = proposals.getReview({ projectRoot: wt, worktreeRoot: wt, proposalId: 'SP-HTML', revision: 1 })
    assert.equal(reloaded?.state, 'pending_review')
    assert.equal(reloaded?.decision, null)
    assert.ok(renderReviewHtml(reloaded!).includes('@media (max-width: 820px)'))
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
