export const CODE_RULER_CSS = `
.cr-page {
  padding: 20px 24px 36px;
  max-width: 1120px;
  margin: 0 auto;
  color: var(--dsw-alias-text-primary, #1f2328);
  font-family: var(--dsw-font-family-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
  font-size: 13px;
  line-height: 1.5;
  box-sizing: border-box;
}
.cr-page *, .cr-embed *, .cr-review-shell *, .cr-archive-shell * {
  box-sizing: border-box;
}
.cr-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
}
.cr-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
}
.cr-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
.cr-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25));
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.08));
  color: var(--dsw-alias-text-secondary, #59636e);
}
.cr-badge-green {
  background: rgba(22, 163, 74, 0.12);
  border-color: rgba(22, 163, 74, 0.35);
  color: #15803d;
}
.cr-badge-amber {
  background: rgba(217, 119, 6, 0.13);
  border-color: rgba(217, 119, 6, 0.35);
  color: #b45309;
}
.cr-badge-red {
  background: rgba(220, 38, 38, 0.12);
  border-color: rgba(220, 38, 38, 0.35);
  color: #b91c1c;
}
.cr-badge-blue {
  background: rgba(37, 99, 235, 0.12);
  border-color: rgba(37, 99, 235, 0.32);
  color: #1d4ed8;
}
.cr-tabs {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.1));
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18));
}
.cr-tab {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--dsw-alias-text-secondary, #59636e);
  font-size: 12px;
  font-weight: 500;
  padding: 5px 12px;
  border-radius: 7px;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.cr-tab.is-active {
  background: var(--dsw-alias-bg-layer1, #ffffff);
  color: var(--dsw-alias-text-primary, #1f2328);
  box-shadow: 0 1px 2px rgba(0,0,0,0.08);
}
.cr-card {
  background: var(--dsw-alias-bg-layer1, rgba(255,255,255,0.04));
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  border-radius: 12px;
  padding: 14px 16px;
  margin-bottom: 14px;
}
.cr-card-title {
  margin: 0 0 8px;
  font-size: 14px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cr-muted {
  color: var(--dsw-alias-text-tertiary, #6e7781);
  font-size: 12px;
}
.cr-grid-3 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
  gap: 12px;
}
.cr-grid-4 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
}
.cr-kpi {
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.06));
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18));
  border-radius: 10px;
  padding: 12px 14px;
}
.cr-kpi-label {
  font-size: 11px;
  color: var(--dsw-alias-text-tertiary, #6e7781);
  margin-bottom: 4px;
}
.cr-kpi-val {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
}
.cr-field-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 0;
  border-top: 1px dashed var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.cr-field-row:first-of-type {
  border-top: none;
  padding-top: 2px;
}
.cr-label-col {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 160px;
}
.cr-select, .cr-input, .cr-textarea {
  font: inherit;
  color: var(--dsw-alias-text-primary, #1f2328);
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.08));
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  border-radius: 7px;
  padding: 5px 8px;
}
.cr-textarea {
  width: 100%;
  min-height: 70px;
  resize: vertical;
}
.cr-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.1));
  color: var(--dsw-alias-text-primary, #1f2328);
  border-radius: 7px;
  padding: 5px 11px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: opacity 0.15s, background 0.15s, border-color 0.15s;
}
.cr-btn:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l1, rgba(128,128,128,0.45));
}
.cr-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.cr-btn-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}
.cr-btn-green {
  background: #16a34a;
  border-color: #16a34a;
  color: #ffffff;
}
.cr-btn-amber {
  background: #d97706;
  border-color: #d97706;
  color: #ffffff;
}
.cr-btn-danger {
  background: rgba(220, 38, 38, 0.12);
  border-color: rgba(220, 38, 38, 0.35);
  color: #dc2626;
}
.cr-btn-xs {
  padding: 2px 7px;
  font-size: 11px;
  border-radius: 5px;
}

/* Composer pill matching DSH left control styling */
.cr-composer-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: transparent;
  color: var(--dsw-alias-text-secondary, #59636e);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s ease;
}
.cr-composer-pill:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.1));
  color: var(--dsw-alias-text-primary, #1f2328);
}
.cr-composer-pill.is-on {
  background: rgba(37, 99, 235, 0.12);
  border-color: rgba(37, 99, 235, 0.45);
  color: #2563eb;
}
.cr-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: currentColor;
  opacity: 0.45;
}
.cr-composer-pill.is-on .cr-dot {
  opacity: 1;
}

/* Switch */
.cr-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
}
.cr-switch-track {
  width: 34px;
  height: 18px;
  border-radius: 999px;
  background: rgba(128,128,128,0.32);
  position: relative;
  transition: background 0.15s;
}
.cr-switch-track.is-on {
  background: #2563eb;
}
.cr-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 999px;
  background: #ffffff;
  transition: transform 0.15s;
}
.cr-switch-track.is-on .cr-switch-thumb {
  transform: translateX(16px);
}

/* Stacked bar */
.cr-stack-bar {
  height: 12px;
  border-radius: 999px;
  overflow: hidden;
  display: flex;
  background: rgba(128,128,128,0.14);
  margin: 8px 0 10px;
}
.cr-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.cr-table th, .cr-table td {
  text-align: left;
  padding: 7px 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.cr-table th {
  font-weight: 600;
  color: var(--dsw-alias-text-secondary, #59636e);
  font-size: 11px;
}

/* Two-pane conversation view shells (审阅 & 档案) */
.cr-review-shell, .cr-archive-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--dsw-alias-text-primary, #1f2328);
  font-family: var(--dsw-font-family-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
  font-size: 13px;
}
.cr-view-topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  background: var(--dsw-alias-bg-layer1, transparent);
}
.cr-split {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.cr-left-rail {
  width: 280px;
  min-width: 230px;
  max-width: 320px;
  border-right: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cr-main-pane {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding: 14px 18px 80px;
}
.cr-rail-item {
  width: 100%;
  text-align: left;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cr-rail-item:hover {
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.08));
}
.cr-rail-item.is-active {
  background: rgba(37, 99, 235, 0.1);
  border-color: rgba(37, 99, 235, 0.35);
}

/* Word Track-Changes Hunk Cards */
.cr-file-card {
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.24));
  border-radius: 10px;
  overflow: hidden;
  margin-bottom: 14px;
}
.cr-file-hdr {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.08));
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
}
.cr-hunk-box {
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18));
}
.cr-hunk-box:first-child {
  border-top: none;
}
.cr-hunk-box.is-unselected {
  opacity: 0.62;
}
.cr-hunk-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 12px;
  background: rgba(37, 99, 235, 0.05);
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.14));
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
}
.cr-diff-table {
  width: 100%;
  border-collapse: collapse;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  line-height: 1.45;
}
.cr-diff-row {
  transition: background 0.1s;
}
.cr-diff-row:hover {
  filter: brightness(0.97);
}
.cr-diff-ln {
  width: 42px;
  min-width: 42px;
  text-align: right;
  padding: 1px 6px;
  color: var(--dsw-alias-text-tertiary, #6e7781);
  user-select: none;
  border-right: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.12));
  font-size: 11px;
}
.cr-diff-sign {
  width: 22px;
  text-align: center;
  user-select: none;
  font-weight: 700;
}
.cr-diff-code {
  padding: 1px 10px 1px 4px;
  white-space: pre-wrap;
  word-break: break-word;
}
.cr-diff-add {
  background: rgba(22, 163, 74, 0.12);
}
.cr-diff-add .cr-diff-code {
  text-decoration: underline;
  text-decoration-color: rgba(22, 163, 74, 0.55);
  text-underline-offset: 2px;
}
.cr-diff-del {
  background: rgba(220, 38, 38, 0.11);
}
.cr-diff-del .cr-diff-code {
  text-decoration: line-through;
  text-decoration-color: rgba(220, 38, 38, 0.72);
}
.cr-annotation-list {
  padding: 8px 12px;
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.04));
  border-top: 1px dashed var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cr-annotation-card {
  border-left: 3px solid #d97706;
  background: rgba(245, 158, 11, 0.08);
  border-radius: 6px;
  padding: 8px 10px;
}
.cr-sticky-actionbar {
  position: sticky;
  bottom: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25));
  background: var(--dsw-alias-bg-layer1, #ffffff);
  box-shadow: 0 -4px 12px rgba(0, 0, 0, 0.06);
  z-index: 4;
}

/* Archives code & outline */
.cr-outline-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 12px;
}
.cr-outline-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 7px;
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.06));
}
.cr-doc-viewer {
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
  border-radius: 10px;
  overflow: hidden;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
}
.cr-doc-line {
  display: flex;
  padding: 1px 10px 1px 0;
}
.cr-doc-line.is-highlight {
  background: rgba(245, 158, 11, 0.18);
}
.cr-modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0,0,0,0.42);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: 16px;
}
.cr-modal {
  width: 100%;
  max-width: 640px;
  max-height: 88vh;
  overflow-y: auto;
  background: var(--dsw-alias-bg-layer1, #ffffff);
  color: var(--dsw-alias-text-primary, #1f2328);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3));
  border-radius: 14px;
  padding: 16px 18px;
  box-shadow: 0 12px 32px rgba(0,0,0,0.24);
}
`
