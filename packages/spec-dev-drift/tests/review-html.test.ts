import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ProposalService } from '../src/proposals/service.ts'
import { exportReviewHtml, renderReviewHtml } from '../src/review/html-renderer.ts'
import { StateDatabase } from '../src/storage/db.ts'

test('renderReviewHtml escapes HTML special characters, binds exact reviewDigest, uses no network URLs, and leaves DB untouched', () => {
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

    const outHtml = join(root, 'review.html')
    exportReviewHtml(created.review, outHtml)
    const html = readFileSync(outHtml, 'utf8')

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
