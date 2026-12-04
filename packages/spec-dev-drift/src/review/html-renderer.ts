import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DiffLineMapping } from '../proposals/diff.ts'
import type { ReviewView } from '../proposals/service.ts'

export interface RenderReviewHtmlOptions {
  readonly title?: string
  readonly baselineLabel?: string
}

const ESCAPE_RE = /[&<>'"]/g
const ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtmlText(text: string): string {
  return text.replace(ESCAPE_RE, (ch) => ESCAPE_MAP[ch])
}

function escapeJsonScriptText(json: string): string {
  return json
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
}

function appendDiffLineRow(out: string[], line: DiffLineMapping): void {
  const cls = line.kind === 'add' ? 'line-add' : line.kind === 'del' ? 'line-del' : 'line-ctx'
  const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '
  const oldNo = line.oldLine !== null ? String(line.oldLine) : ''
  const newNo = line.newLine !== null ? String(line.newLine) : ''
  const noEol = line.hasNewline ? '' : '<span class="no-eol">\\ No newline at end of file</span>'
  out.push(
    `<tr class="diff-line ${cls}"><td class="ln">${oldNo}</td><td class="ln">${newNo}</td><td class="sig">${sign}</td><td class="code"><code>${escapeHtmlText(line.content)}</code>${noEol}</td></tr>`,
  )
}

export function renderReviewHtml(review: ReviewView, options?: RenderReviewHtmlOptions): string {
  const pageTitle = options?.title?.trim() || `${review.proposalId}@${review.revision} · ${review.title}`
  const baselineLabel = options?.baselineLabel?.trim() || `${review.projectId.slice(0, 8)}/${review.worktreeId.slice(0, 8)}`
  const hostApproveCmd = `/sdd review approve ${review.proposalId}@${review.revision} ${review.shortCode}`
  const hostReturnCmd = `/sdd review return ${review.proposalId}@${review.revision} ${review.shortCode} <意见>`
  const hostRejectCmd = `/sdd review reject ${review.proposalId}@${review.revision} ${review.shortCode} <理由>`

  const navParts: string[] = []
  const sectionParts: string[] = []

  for (let idx = 0; idx < review.files.length; idx += 1) {
    const f = review.files[idx]
    const escapedPath = escapeHtmlText(f.path)
    const escapedOp = escapeHtmlText(f.op)
    let adds = 0
    let dels = 0

    if (f.hunks.length === 0) {
      sectionParts.push(
        `<section class="file-card" id="file-${idx}" data-file-section="${idx}"><header class="file-hdr"><span class="op-badge op-${escapedOp}">${escapedOp}</span><strong>${escapedPath}</strong><span class="sha-meta">before: <code>${escapeHtmlText(f.beforeSha?.slice(0, 12) ?? 'null')}</code> · after: <code>${escapeHtmlText(f.afterSha?.slice(0, 12) ?? 'null')}</code></span></header><div class="empty-file-note">${escapeHtmlText(f.diffPatch || '(no line hunks)')}</div></section>`,
      )
    } else {
      const hunkParts: string[] = []
      for (let hIdx = 0; hIdx < f.hunks.length; hIdx += 1) {
        const h = f.hunks[hIdx]
        const hdr = `@@ -${h.oldStart},${h.oldCount} +${h.newStart},${h.newCount} @@`
        const rowParts: string[] = []
        for (let lIdx = 0; lIdx < h.lines.length; lIdx += 1) {
          const l = h.lines[lIdx]
          if (l.kind === 'add') adds += 1
          else if (l.kind === 'del') dels += 1
          appendDiffLineRow(rowParts, l)
        }
        hunkParts.push(
          `<details class="hunk" open data-hunk-anchor="${idx}-${hIdx}"><summary class="hunk-hdr">${escapeHtmlText(hdr)}</summary><table class="diff-table"><tbody>${rowParts.join('')}</tbody></table></details>`,
        )
      }
      sectionParts.push(
        `<section class="file-card" id="file-${idx}" data-file-section="${idx}"><header class="file-hdr"><span class="op-badge op-${escapedOp}">${escapedOp}</span><strong>${escapedPath}</strong><span class="sha-meta">before: <code>${escapeHtmlText(f.beforeSha?.slice(0, 12) ?? 'null')}</code> · after: <code>${escapeHtmlText(f.afterSha?.slice(0, 12) ?? 'null')}</code></span></header>${hunkParts.join('')}</section>`,
      )
    }

    navParts.push(
      `<button type="button" class="nav-file" data-file-index="${idx}" title="${escapedPath}"><span class="op-badge op-${escapedOp}">${escapedOp}</span><span class="nav-path">${escapedPath}</span><span class="nav-stats">+${adds} -${dels}</span></button>`,
    )
  }

  const embeddedMeta = escapeJsonScriptText(
    JSON.stringify({
      proposalId: review.proposalId,
      revision: review.revision,
      state: review.state,
      shortCode: review.shortCode,
      reviewDigest: review.reviewDigest,
      projectId: review.projectId,
      worktreeId: review.worktreeId,
      fileCount: review.files.length,
    }),
  )

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtmlText(pageTitle)}</title>
<style>
  :root { color-scheme: light dark; --bg: #0f172a; --panel: #1e293b; --border: #334155; --fg: #e2e8f0; --muted: #94a3b8; --accent: #38bdf8; --add-bg: rgba(34,197,94,.16); --del-bg: rgba(239,68,68,.16); }
  @media (prefers-color-scheme: light) { :root { --bg: #f8fafc; --panel: #ffffff; --border: #cbd5e1; --fg: #0f172a; --muted: #475569; --accent: #0284c7; --add-bg: #dcfce7; --del-bg: #fee2e2; } }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--fg); line-height: 1.5; }
  .topbar { position: sticky; top: 0; z-index: 10; background: var(--panel); border-bottom: 1px solid var(--border); padding: 12px 16px; }
  .title-row { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; border: 1px solid var(--border); background: var(--bg); }
  .mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; word-break: break-all; }
  .readonly-banner { margin-top: 8px; padding: 8px 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); font-size: 13px; }
  .cmd-box { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 6px; }
  .layout { display: grid; grid-template-columns: 260px 1fr; gap: 16px; padding: 16px; max-width: 1440px; margin: 0 auto; }
  .sidebar { position: sticky; top: 130px; align-self: start; background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 10px; }
  .nav-file { width: 100%; display: flex; gap: 6px; align-items: center; text-align: left; padding: 6px 8px; margin-bottom: 4px; background: transparent; color: inherit; border: 1px solid transparent; border-radius: 6px; cursor: pointer; font-size: 12px; }
  .nav-file:hover, .nav-file.active { border-color: var(--accent); background: var(--bg); }
  .nav-path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .file-card { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; margin-bottom: 16px; overflow: hidden; }
  .file-hdr { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; padding: 10px 12px; border-bottom: 1px solid var(--border); }
  .sha-meta { margin-left: auto; color: var(--muted); font-size: 12px; }
  .op-badge { text-transform: uppercase; font-size: 10px; padding: 1px 6px; border-radius: 4px; border: 1px solid var(--border); }
  .hunk-hdr { padding: 6px 12px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; color: var(--accent); cursor: pointer; background: var(--bg); border-bottom: 1px solid var(--border); }
  .diff-table { width: 100%; border-collapse: collapse; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; }
  .diff-line td { padding: 1px 6px; vertical-align: top; }
  .ln { width: 44px; text-align: right; color: var(--muted); user-select: none; border-right: 1px solid var(--border); }
  .sig { width: 18px; text-align: center; user-select: none; }
  .code { white-space: pre-wrap; word-break: break-word; }
  .line-add { background: var(--add-bg); }
  .line-del { background: var(--del-bg); }
  .no-eol { display: inline-block; margin-left: 8px; color: var(--muted); font-style: italic; }
  .empty-file-note { padding: 10px 12px; font-family: ui-monospace, Consolas, monospace; font-size: 12px; white-space: pre-wrap; color: var(--muted); }
  .kbd-hint { color: var(--muted); font-size: 12px; margin-top: 8px; }
  button.copy-btn { padding: 3px 8px; border-radius: 4px; border: 1px solid var(--border); background: var(--panel); color: inherit; cursor: pointer; font-size: 12px; }
  @media (max-width: 820px) { .layout { grid-template-columns: 1fr; padding: 10px; } .sidebar { position: static; } }
</style>
</head>
<body>
<header class="topbar">
  <div class="title-row">
    <strong>${escapeHtmlText(pageTitle)}</strong>
    <span class="pill">修订 ${review.revision}</span>
    <span class="pill">状态 ${escapeHtmlText(review.state)}</span>
    <span class="pill">基线 ${escapeHtmlText(baselineLabel)}</span>
    <span class="pill mono">短码 ${escapeHtmlText(review.shortCode)}</span>
  </div>
  <div class="mono" style="margin-top:4px;color:var(--muted)">
    reviewDigest: ${escapeHtmlText(review.reviewDigest)} · 证据版本: ${escapeHtmlText(review.evidenceVersion)}
  </div>
  <div style="margin-top:4px;font-size:13px">修改理由：${escapeHtmlText(review.rationale)}</div>
  <div class="readonly-banner">
    <strong>离线只读审阅副本</strong>：打开或刷新本页不会产生任何审批决定。请回到 DSH 可信宿主执行确认命令：
    <div class="cmd-box">
      <code class="mono" id="approve-cmd">${escapeHtmlText(hostApproveCmd)}</code>
      <button type="button" class="copy-btn" data-copy-target="approve-cmd">复制批准命令</button>
      <span class="mono" style="color:var(--muted)">退回: ${escapeHtmlText(hostReturnCmd)} · 拒绝: ${escapeHtmlText(hostRejectCmd)}</span>
    </div>
  </div>
</header>
<main class="layout">
  <aside class="sidebar" aria-label="文件导航">
    <div style="font-size:12px;color:var(--muted);margin-bottom:6px">变更文件 (${review.files.length})</div>
    ${navParts.join('')}
    <div class="kbd-hint">快捷键：<code>j</code>/<code>k</code> 切换文件 · <code>n</code>/<code>p</code> 切换变更块</div>
  </aside>
  <section class="files-col">${sectionParts.join('')}</section>
</main>
<script type="application/json" id="sdd-review-meta">${embeddedMeta}</script>
<script>
(() => {
  const files = Array.from(document.querySelectorAll('[data-file-section]'));
  const navs = Array.from(document.querySelectorAll('[data-file-index]'));
  const hunks = Array.from(document.querySelectorAll('[data-hunk-anchor]'));
  let fileIdx = 0;
  let hunkIdx = -1;
  function selectFile(idx) {
    if (!files.length) return;
    fileIdx = Math.max(0, Math.min(files.length - 1, idx));
    navs.forEach((b, i) => b.classList.toggle('active', i === fileIdx));
    files[fileIdx].scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      document.body.removeChild(ta);
    }
  }
  navs.forEach((btn) => btn.addEventListener('click', () => selectFile(Number(btn.dataset.fileIndex))));
  document.querySelectorAll('[data-copy-target]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const el = document.getElementById(btn.dataset.copyTarget);
      if (!el) return;
      const text = el.textContent || '';
      let copied = false;
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(text);
          copied = true;
        } catch {
          copied = fallbackCopy(text);
        }
      } else {
        copied = fallbackCopy(text);
      }
      if (copied) btn.textContent = '已复制';
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.key === 'j') selectFile(fileIdx + 1);
    else if (e.key === 'k') selectFile(fileIdx - 1);
    else if (e.key === 'n' && hunks.length) { hunkIdx = Math.min(hunks.length - 1, hunkIdx + 1); hunks[hunkIdx].open = true; hunks[hunkIdx].scrollIntoView({ block: 'center' }); }
    else if (e.key === 'p' && hunks.length) { hunkIdx = Math.max(0, hunkIdx - 1); hunks[hunkIdx].open = true; hunks[hunkIdx].scrollIntoView({ block: 'center' }); }
  });
  if (navs[0]) navs[0].classList.add('active');
})();
</script>
</body>
</html>
`
}

export function exportReviewHtml(review: ReviewView, outPath: string, options?: RenderReviewHtmlOptions): string {
  const html = renderReviewHtml(review, options)
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, html, 'utf8')
  return outPath
}
