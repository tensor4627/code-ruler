export const CODE_RULER_CSS = `
:root {
  --cr-font-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace;

  --cr-fs-xs: 11px;
  --cr-fs-sm: 12px;
  --cr-fs-md: 13.5px;
  --cr-fs-lg: 16px;

  --cr-radius-sm: 6px;
  --cr-radius-md: 10px;
  --cr-radius-lg: 14px;
  --cr-radius-pill: 999px;

  --cr-ease: cubic-bezier(0.2, 0.8, 0.2, 1);
  --cr-dur-fast: 140ms;
  --cr-dur-base: 200ms;
  --cr-dur-slow: 260ms;
}

/* DSH declares its theme aliases on body. Resolve our aliases on the same element. */
body {
  --cr-font-sans: var(--dsw-font-family-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif);
  --cr-color-scheme: light;
  --cr-accent: var(--dsw-alias-button-info-fill, #4d6bfe);
  --cr-accent-text: color-mix(in srgb, var(--cr-accent) 78%, var(--cr-text));
  --cr-accent-soft: color-mix(in srgb, var(--cr-accent) 12%, transparent);
  --cr-accent-border: color-mix(in srgb, var(--cr-accent) 34%, transparent);
  --cr-primary-fill: color-mix(in srgb, var(--cr-accent) 86%, #111827);
  --cr-primary-hover: color-mix(in srgb, var(--cr-primary-fill) 90%, #111827);
  --cr-primary-ink: var(--dsw-alias-label-primary-foreground, #ffffff);
  --cr-accent-hover: var(--cr-primary-hover);

  --cr-green: #16a34a;
  --cr-green-fg: #15803d;
  --cr-green-action: color-mix(in srgb, var(--cr-green) 76%, #082f18);
  --cr-green-action-hover: color-mix(in srgb, var(--cr-green-action) 88%, #000000);
  --cr-amber: #d97706;
  --cr-amber-fg: #b45309;
  --cr-red: #dc2626;
  --cr-red-fg: #b91c1c;
  --cr-blue-fg: #3b5bfd;
  --cr-danger-fg: var(--cr-red-fg);
  --cr-neutral: #64748b;

  --cr-surface-fallback: #ffffff;
  --cr-elevated-fallback: #ffffff;
  --cr-text-fallback: #1f2328;
  --cr-secondary-fallback: #59636e;
  --cr-muted-fallback: #6e7781;
  --cr-surface: var(--dsw-alias-bg-layer-1, var(--cr-surface-fallback));
  --cr-surface-elevated: var(--dsw-alias-bg-layer-2, var(--cr-elevated-fallback));
  --cr-surface-subtle: color-mix(in srgb, var(--cr-surface) 95%, var(--cr-text));
  --cr-surface-hover: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--cr-surface) 90%, var(--cr-text)));
  --cr-border: var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.18));
  --cr-border-strong: var(--dsw-alias-border-l4, rgba(128, 128, 128, 0.34));
  --cr-text: var(--dsw-alias-label-primary, var(--cr-text-fallback));
  --cr-text-secondary: var(--dsw-alias-label-secondary, var(--cr-secondary-fallback));
  --cr-text-muted: var(--dsw-alias-label-tertiary, var(--cr-muted-fallback));
  --cr-shadow-sm: 0 0 0 1px var(--cr-border), 0 1px 2px rgba(15, 23, 42, 0.08);
  --cr-shadow-md: 0 6px 20px rgba(15, 23, 42, 0.14), 0 1px 3px rgba(15, 23, 42, 0.08);
  --cr-shadow-lg: 0 16px 40px rgba(15, 23, 42, 0.22), 0 2px 6px rgba(15, 23, 42, 0.1);
}

body[data-ds-dark-theme] {
  --cr-color-scheme: dark;
  --cr-accent: var(--dsw-alias-button-info-fill, #7ea0ff);
  --cr-accent-soft: color-mix(in srgb, var(--cr-accent) 16%, transparent);
  --cr-accent-border: color-mix(in srgb, var(--cr-accent) 42%, transparent);
  --cr-primary-fill: var(--cr-accent);
  --cr-primary-hover: color-mix(in srgb, var(--cr-primary-fill) 88%, #ffffff);
  --cr-primary-ink: var(--dsw-alias-label-primary-foreground, #0f1115);
  --cr-green: #15803d;
  --cr-green-fg: #4ade80;
  --cr-green-action: #16803c;
  --cr-green-action-hover: color-mix(in srgb, var(--cr-green-action) 84%, #ffffff);
  --cr-amber-fg: #fbbf24;
  --cr-red-fg: #f87171;
  --cr-blue-fg: #7ea0ff;
  --cr-surface-fallback: #171b24;
  --cr-elevated-fallback: #232937;
  --cr-text-fallback: #f3f5f8;
  --cr-secondary-fallback: #c0c7d1;
  --cr-muted-fallback: #a4afbf;
  --cr-shadow-sm: 0 0 0 1px var(--cr-border), 0 1px 2px rgba(0, 0, 0, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.05);
  --cr-shadow-md: 0 10px 28px rgba(0, 0, 0, 0.44), inset 0 1px 0 rgba(255, 255, 255, 0.07);
  --cr-shadow-lg: 0 20px 48px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

:where(.cr-page, .cr-embed, .cr-review-shell, .cr-archive-shell) {
  color-scheme: var(--cr-color-scheme);
}

@keyframes cr-fade-up {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes cr-pop-in {
  from {
    opacity: 0;
    transform: translateY(3px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes cr-backdrop-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes cr-modal-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes cr-highlight-flash {
  0% { background: color-mix(in srgb, var(--cr-amber) 34%, transparent); }
  100% { background: color-mix(in srgb, var(--cr-amber) 14%, transparent); }
}

@keyframes cr-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

/* Page Shell (Control Center) */
.cr-page {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  min-height: 0;
  padding: 20px clamp(14px, 3vw, 28px) 20px;
  max-width: 1120px;
  margin: 0 auto;
  color: var(--cr-text);
  font-family: var(--cr-font-sans);
  -webkit-font-smoothing: antialiased;
  font-size: 13px;
  line-height: 1.5;
  box-sizing: border-box;
}
html[data-platform="darwin"] [data-sidebar-collapsed="true"] .cr-page {
  padding-top: var(--dsh-frame-top-clearance, 48px);
}
.cr-page *, .cr-embed *, .cr-review-shell *, .cr-archive-shell * {
  box-sizing: border-box;
}
:is(.cr-page, .cr-embed, .cr-review-shell, .cr-archive-shell) input[type="checkbox"] {
  accent-color: var(--cr-accent);
  cursor: pointer;
}
.cr-chevron-rot {
  display: inline-flex;
  transition: transform var(--cr-dur-fast) var(--cr-ease);
}
.cr-chevron-rot.is-rotated {
  transform: rotate(180deg);
}
.cr-tabs-scroll {
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}
.cr-tabs-scroll::-webkit-scrollbar {
  display: none;
}

.cr-header {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--cr-border);
}
.cr-title-group {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  align-items: center;
  gap: 10px;
}
.cr-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.cr-page-content {
  flex: 1 1 0%;
  min-height: 0;
  min-width: 0;
  overflow: auto;
  overscroll-behavior: contain;
  animation: cr-fade-up var(--cr-dur-base) var(--cr-ease);
}
.cr-page-content:focus-visible {
  outline: 2px solid var(--cr-accent);
  outline-offset: -2px;
}
.cr-page-content-embedded {
  display: flex;
  flex-direction: column;
}
.cr-page-content-embedded > .cr-page-panel {
  flex: 1 1 0%;
  min-height: 0;
  margin-bottom: 0;
  padding: 0;
  overflow: hidden;
}

.cr-view-enter {
  animation: cr-fade-up var(--cr-dur-fast) var(--cr-ease);
}

/* Badges */
.cr-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--cr-radius-pill);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  border: 1px solid var(--cr-border);
  background: var(--cr-surface-subtle);
  color: var(--cr-text-secondary);
  white-space: nowrap;
}
.cr-badge-green {
  background: color-mix(in srgb, var(--cr-green) 13%, transparent);
  border-color: color-mix(in srgb, var(--cr-green) 32%, transparent);
  color: var(--cr-green-fg);
}
.cr-badge-amber {
  background: color-mix(in srgb, var(--cr-amber) 14%, transparent);
  border-color: color-mix(in srgb, var(--cr-amber) 34%, transparent);
  color: var(--cr-amber-fg);
}
.cr-badge-red {
  background: color-mix(in srgb, var(--cr-red) 13%, transparent);
  border-color: color-mix(in srgb, var(--cr-red) 34%, transparent);
  color: var(--cr-red-fg);
}
.cr-badge-blue {
  background: var(--cr-accent-soft);
  border-color: var(--cr-accent-border);
  color: var(--cr-blue-fg);
}

/* Segmented Tabs */
.cr-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--cr-radius-md);
  background: var(--cr-surface-subtle);
  border: 1px solid var(--cr-border);
}
.cr-tab {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: none;
  background: transparent;
  color: var(--cr-text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  padding: 5px 11px;
  border-radius: var(--cr-radius-sm);
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--cr-dur-fast) var(--cr-ease), color var(--cr-dur-fast) var(--cr-ease), box-shadow var(--cr-dur-fast) var(--cr-ease), transform var(--cr-dur-fast) var(--cr-ease);
}
.cr-tab:hover:not(.is-active) {
  color: var(--cr-text);
  background: color-mix(in srgb, var(--cr-surface-hover) 70%, transparent);
}
.cr-tab:active {
  transform: scale(0.98);
}
.cr-tab.is-active {
  background: var(--cr-surface-elevated);
  color: var(--cr-text);
  box-shadow: 0 0 0 1px var(--cr-border), 0 1px 2px rgba(0, 0, 0, 0.08);
}

.cr-tab:focus-visible,
.cr-btn:focus-visible,
.cr-rail-item:focus-visible,
.cr-composer-pill:focus-visible,
.cr-select:focus-visible,
.cr-input:focus-visible,
.cr-textarea:focus-visible,
.cr-tech-details > summary:focus-visible {
  outline: 2px solid var(--cr-accent);
  outline-offset: 1px;
}

/* Cards & Grids */
.cr-card {
  background: var(--cr-surface);
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-md);
  padding: 14px 16px;
  margin-bottom: 12px;
}
.cr-card-title {
  margin: 0 0 10px;
  font-size: 13.5px;
  font-weight: 600;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cr-muted {
  color: var(--cr-text-muted);
  font-size: 12px;
}
.cr-role-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr));
  align-items: stretch;
  gap: 12px;
}
.cr-role-grid > .cr-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  margin-bottom: 0;
  overflow-wrap: anywhere;
}
.cr-role-card-footer {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--cr-border);
  color: var(--cr-text-muted);
  font-size: 11.5px;
}
.cr-grid-4 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 10px;
}
.cr-kpi {
  background: var(--cr-surface-subtle);
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-md);
  padding: 12px 14px;
  transition: border-color var(--cr-dur-fast) var(--cr-ease);
}
.cr-kpi:hover {
  border-color: var(--cr-border-strong);
}
.cr-kpi-label {
  font-size: 11px;
  color: var(--cr-text-muted);
  margin-bottom: 4px;
}
.cr-kpi-val {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.25;
}

/* Clean solid dividers instead of dashed */
.cr-field-row, .cr-model-field {
  padding: 10px 0;
  border-top: 1px solid var(--cr-border);
}
.cr-field-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.cr-field-row:first-of-type {
  border-top: none;
  padding-top: 2px;
}
.cr-field-row:last-child {
  padding-bottom: 2px;
}
.cr-label-col {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: min(100%, 160px);
  flex: 1 1 240px;
}
.cr-audit-triggers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.cr-trigger-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--cr-radius-pill);
  border: 1px solid var(--cr-border);
  background: var(--cr-surface-subtle);
  color: var(--cr-text-secondary);
  font-size: 12px;
  cursor: pointer;
  user-select: none;
  transition: background var(--cr-dur-fast) var(--cr-ease), border-color var(--cr-dur-fast) var(--cr-ease), color var(--cr-dur-fast) var(--cr-ease);
}
.cr-trigger-chip:hover {
  border-color: var(--cr-border-strong);
  color: var(--cr-text);
}
.cr-trigger-chip.is-checked {
  background: var(--cr-accent-soft);
  border-color: var(--cr-accent-border);
  color: var(--cr-blue-fg);
}
.cr-trigger-chip input {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

/* Model Picker */
.cr-model-field, .cr-model-control {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}
.cr-model-field {
  gap: 8px;
}
.cr-model-control {
  gap: 4px;
  font-size: 12px;
}
.cr-model-details {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  animation: cr-fade-up var(--cr-dur-fast) var(--cr-ease);
}
.cr-model-details > .cr-model-control {
  flex: 1 1 11rem;
}
.cr-model-details > .cr-model-effort {
  flex-basis: 100%;
}
.cr-select {
  min-width: 0;
  max-width: 100%;
}
.cr-model-control > .cr-select {
  width: 100%;
  text-overflow: ellipsis;
}
.cr-select, .cr-input, .cr-textarea {
  font: inherit;
  font-size: 12.5px;
  color: var(--cr-text);
  background: var(--cr-surface-subtle);
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-sm);
  padding: 5px 9px;
  transition: border-color var(--cr-dur-fast) var(--cr-ease), background var(--cr-dur-fast) var(--cr-ease);
}
.cr-select:hover:not(:disabled),
.cr-input:hover:not(:disabled),
.cr-textarea:hover:not(:disabled) {
  border-color: var(--cr-border-strong);
}
.cr-select:focus,
.cr-input:focus,
.cr-textarea:focus {
  border-color: var(--cr-accent);
  background: var(--cr-surface);
}
.cr-textarea {
  width: 100%;
  min-height: 76px;
  resize: vertical;
  line-height: 1.55;
}

/* Buttons */
.cr-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 1px solid var(--cr-border);
  background: var(--cr-surface-subtle);
  color: var(--cr-text);
  border-radius: var(--cr-radius-sm);
  padding: 5px 11px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background var(--cr-dur-fast) var(--cr-ease),
    border-color var(--cr-dur-fast) var(--cr-ease),
    color var(--cr-dur-fast) var(--cr-ease),
    opacity var(--cr-dur-fast) var(--cr-ease),
    transform var(--cr-dur-fast) var(--cr-ease);
}
.cr-btn:hover:not(:disabled) {
  background: var(--cr-surface-hover);
  border-color: var(--cr-border-strong);
}
.cr-btn:active:not(:disabled) {
  transform: scale(0.98);
}
.cr-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.cr-btn-ghost {
  border-color: transparent;
  background: transparent;
  color: var(--cr-text-secondary);
}
.cr-btn-ghost:hover:not(:disabled) {
  background: var(--cr-surface-hover);
  border-color: transparent;
  color: var(--cr-text);
}
.cr-btn-primary {
  background: var(--cr-primary-fill);
  border-color: var(--cr-primary-fill);
  color: var(--cr-primary-ink);
}
.cr-btn-primary:hover:not(:disabled) {
  background: var(--cr-primary-hover);
  border-color: var(--cr-primary-hover);
  color: var(--cr-primary-ink);
}
.cr-btn-green {
  background: var(--cr-green-action);
  border-color: var(--cr-green-action);
  color: #ffffff;
}
.cr-btn-green:hover:not(:disabled) {
  background: var(--cr-green-action-hover);
  border-color: var(--cr-green-action-hover);
  color: #ffffff;
}
.cr-btn-amber {
  background: color-mix(in srgb, var(--cr-amber) 14%, transparent);
  border-color: color-mix(in srgb, var(--cr-amber) 38%, transparent);
  color: var(--cr-amber-fg);
}
.cr-btn-amber:hover:not(:disabled) {
  background: color-mix(in srgb, var(--cr-amber) 22%, transparent);
  border-color: color-mix(in srgb, var(--cr-amber) 50%, transparent);
}
.cr-btn-danger {
  background: color-mix(in srgb, var(--cr-red) 12%, transparent);
  border-color: color-mix(in srgb, var(--cr-red) 34%, transparent);
  color: var(--cr-danger-fg);
}
.cr-btn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--cr-red) 20%, transparent);
  border-color: color-mix(in srgb, var(--cr-red) 48%, transparent);
}
.cr-btn-xs {
  padding: 3px 8px;
  font-size: 11.5px;
  border-radius: var(--cr-radius-sm);
}
.cr-btn-icon {
  padding: 4px;
  min-width: 24px;
  min-height: 24px;
}

.cr-review-shell .cr-question-send:not(:disabled, .is-stopping) {
  background: var(--cr-primary-fill);
  color: var(--cr-primary-ink);
}
.cr-review-shell .cr-question-send:hover:not(:disabled, .is-stopping) {
  background: var(--cr-primary-hover);
}
.cr-review-shell .cr-question-send.is-stopping:hover:not(:disabled) {
  background: var(--cr-text);
}
.cr-review-shell .cr-question-edit-send:not(:disabled) {
  color: var(--cr-accent-text);
}

/* Collapsible technical metadata */
.cr-tech-details {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--cr-text-muted);
}
.cr-tech-details > summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  list-style: none;
  user-select: none;
  padding: 2px 6px;
  margin-left: -6px;
  border-radius: var(--cr-radius-sm);
  transition: background var(--cr-dur-fast) var(--cr-ease), color var(--cr-dur-fast) var(--cr-ease);
}
.cr-tech-details > summary::before {
  content: "";
  width: 5px;
  height: 5px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform var(--cr-dur-fast) var(--cr-ease);
}
.cr-tech-details[open] > summary::before {
  transform: rotate(45deg);
}
.cr-tech-details > summary::-webkit-details-marker {
  display: none;
}
.cr-tech-details > summary:hover {
  background: var(--cr-surface-hover);
  color: var(--cr-text-secondary);
}
.cr-tech-details-body {
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: var(--cr-radius-sm);
  background: var(--cr-surface-subtle);
  border: 1px solid var(--cr-border);
  font-family: var(--cr-font-mono);
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  white-space: pre-line;
  animation: cr-fade-up var(--cr-dur-fast) var(--cr-ease);
}

/* Composer pill matching DSH left control styling */
.cr-composer-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--cr-radius-pill);
  border: 1px solid var(--cr-border);
  background: transparent;
  color: var(--cr-text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background var(--cr-dur-fast) var(--cr-ease),
    border-color var(--cr-dur-fast) var(--cr-ease),
    color var(--cr-dur-fast) var(--cr-ease),
    transform var(--cr-dur-fast) var(--cr-ease);
}
.cr-composer-pill:hover:not(:disabled) {
  background: var(--cr-surface-hover);
  border-color: var(--cr-border-strong);
  color: var(--cr-text);
}
.cr-composer-pill:active:not(:disabled) {
  transform: scale(0.97);
}
.cr-composer-pill.is-on {
  background: var(--cr-accent-soft);
  border-color: var(--cr-accent-border);
  color: var(--cr-accent-text);
}
.cr-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--cr-radius-pill);
  background: currentColor;
  opacity: 0.35;
  transition: opacity var(--cr-dur-fast) var(--cr-ease), transform var(--cr-dur-fast) var(--cr-ease);
}
.cr-composer-pill.is-on .cr-dot {
  opacity: 1;
}
.cr-composer-pill.is-pending {
  background: color-mix(in srgb, var(--cr-amber) 16%, transparent);
  border-color: color-mix(in srgb, var(--cr-amber) 42%, transparent);
  color: var(--cr-amber-fg);
}
.cr-composer-pill.is-pending .cr-dot {
  opacity: 1;
}
.cr-composer-pill-count {
  font-size: 11px;
  font-weight: 600;
}

/* Switch */
.cr-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
  font-size: 12px;
  color: var(--cr-text-secondary);
}
.cr-switch-input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
  margin: 0;
  pointer-events: none;
}
.cr-switch:focus-within .cr-switch-track {
  outline: 2px solid var(--cr-accent);
  outline-offset: 2px;
}
.cr-switch-track {
  width: 34px;
  height: 18px;
  border-radius: var(--cr-radius-pill);
  background: color-mix(in srgb, var(--cr-text) 48%, var(--cr-surface));
  position: relative;
  transition: background var(--cr-dur-base) var(--cr-ease);
}
.cr-switch-track.is-on {
  background: var(--cr-primary-fill);
}
.cr-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: var(--cr-radius-pill);
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  transition: transform var(--cr-dur-base) var(--cr-ease);
}
.cr-switch-track.is-on .cr-switch-thumb {
  background: var(--cr-primary-ink);
  transform: translateX(16px);
}

/* Stacked bar */
.cr-stack-bar {
  height: 10px;
  border-radius: var(--cr-radius-pill);
  overflow: hidden;
  display: flex;
  gap: 1px;
  background: var(--cr-surface-subtle);
  margin: 8px 0 12px;
}
.cr-stack-bar > div {
  transition: width var(--cr-dur-slow) var(--cr-ease);
}

/* Skeleton Loader */
.cr-skeleton {
  height: 14px;
  border-radius: var(--cr-radius-sm);
  background: linear-gradient(90deg, var(--cr-surface-subtle) 25%, var(--cr-surface-hover) 50%, var(--cr-surface-subtle) 75%);
  background-size: 200% 100%;
  animation: cr-shimmer 1.4s ease-in-out infinite;
}

.cr-table-wrap {
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
}
.cr-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.cr-table th, .cr-table td {
  text-align: left;
  padding: 8px 10px;
  border-bottom: 1px solid var(--cr-border);
}
.cr-table th {
  font-weight: 600;
  color: var(--cr-text-secondary);
  font-size: 11px;
}
.cr-table tbody tr {
  transition: background var(--cr-dur-fast) var(--cr-ease);
}
.cr-table tbody tr:hover {
  background: var(--cr-surface-subtle);
}

/* Two-pane conversation view shells (审阅 & 档案) */
.cr-review-shell, .cr-archive-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--cr-text);
  font-family: var(--cr-font-sans);
  -webkit-font-smoothing: antialiased;
  font-size: 13px;
}
.cr-view-topbar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 44px;
  padding: 7px 14px;
  border-bottom: 1px solid var(--cr-border);
  background: var(--cr-surface);
}
.cr-search-box {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.cr-search-box > svg {
  position: absolute;
  left: 8px;
  color: var(--cr-text-muted);
  pointer-events: none;
}
.cr-search-box > .cr-input {
  padding-left: 26px;
  width: 180px;
}

[data-cr-session-view] {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
[data-cr-session-view] > :is(.cr-review-shell, .cr-archive-shell) {
  flex: 1 1 auto;
  min-width: 0;
  height: auto;
}
[data-cr-session-view] .cr-main-pane {
  padding-bottom: 18px;
}
[data-conversation-content]:has([data-cr-session-view="review"]) > [data-width-handle] {
  display: none;
}

.cr-composer-disclosure {
  display: none;
}
[data-conversation-scroll]:has(> [data-slot="conversation.session"] [data-cr-session-view]) {
  /* The review and archive panes scroll independently of the composer seat. */
  overflow: hidden;

  & > [data-slot="conversation.session"] > :has(> [data-slot="conversation.view"] [data-cr-session-view]) {
    flex: 1 1 0;
    min-height: 0;
    overflow: hidden;
  }
  & > [data-composer-seat] {
    position: sticky;
    inset: auto 0 0;
    flex: none;
    margin-top: auto;
    background: transparent;

    &:has([data-cr-composer-disclosure]) {
      min-block-size: 26px;
    }
  }

  /* Float the native input stack; alternate composers such as approval cards stay in flow. */
  & > [data-composer-seat] :has(> [data-slot="conversation.input.dock"] [data-cr-composer-disclosure]) {
    --cr-composer-motion: 0ms;
    --dsh-composer-text-max-height: min(336px, calc(var(--dsh-conversation-viewport-height, 100dvh) * 0.45));
    position: absolute;
    inset: auto 0 0;
    inline-size: min(100%, calc(var(--dsh-composer-card-max-width, 720px) + 2 * var(--dsh-composer-side-clearance, 16px)));
    margin-inline: auto;
    pointer-events: none;

    @media (prefers-reduced-motion: no-preference) {
      --cr-composer-motion: 180ms;
    }

    & .cr-composer-disclosure {
      display: flex;
      position: absolute;
      z-index: 1;
      inset-block-end: 0;
      inset-inline-start: 50%;
      translate: -50% 0;
      box-sizing: border-box;
      align-items: center;
      justify-content: center;
      inline-size: 40px;
      block-size: 26px;
      padding: 3px 0 0;
      border: 0;
      background: transparent;
      color: var(--cr-text-secondary);
      cursor: pointer;
      pointer-events: auto;
      transition: opacity var(--cr-composer-motion) var(--cr-ease);
    }

    & .cr-composer-disclosure:focus-visible {
      color: var(--cr-text);
      outline: none;
    }

    & .cr-composer-disclosure[aria-expanded="true"] {
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transition: opacity var(--cr-composer-motion) var(--cr-ease), visibility 0s linear var(--cr-composer-motion);
    }

    & .cr-composer-chevron {
      inline-size: 7px;
      block-size: 7px;
      border-block-start: 1px solid currentColor;
      border-inline-end: 1px solid currentColor;
      rotate: -45deg;
    }

    & .cr-composer-disclosure:focus-visible .cr-composer-chevron {
      scale: 1.4;
    }

    & :is([data-composer-card], [data-composer-dock], [data-queue-dock], [data-testid="todo-panel"]) {
      pointer-events: auto;
      transition: opacity var(--cr-composer-motion) var(--cr-ease), transform var(--cr-composer-motion) var(--cr-ease), visibility 0s;
    }

    & [data-composer-dock] {
      flex-wrap: wrap;
      row-gap: 2px;
    }

    &:has([data-cr-composer-disclosure="collapsed"]) :is([data-composer-card], [data-composer-dock], [data-queue-dock], [data-testid="todo-panel"]) {
      visibility: hidden;
      opacity: 0;
      transform: translateY(8px);
      pointer-events: none;
      interactivity: inert;

      @supports (interactivity: inert) {
        transition-delay: 0s, 0s, var(--cr-composer-motion);
      }
    }
  }
}

/* Match the native track structure, timing and easing so the center and sidebars move together. */
:has(> [data-rightbar-col]):is([data-cr-review-motion], :has(> :not([data-rightbar-col]) [data-cr-session-view="review"])):not([data-dragging]) {
  @media (prefers-reduced-motion: no-preference) {
    transition: grid-template-columns var(--ds-transition-duration-slow, 250ms) var(--ds-ease-in-out, ease-in-out);
  }
}
:has(> [data-rightbar-col]):has(> :not([data-rightbar-col]) [data-cr-session-view="review"]):not([data-sidebar-drawer]:not([data-sidebar-collapsed])) {
  grid-template-columns: 0px minmax(0px, 1fr) minmax(0px, 0px) !important;
  --dsh-windows-sidebar-width: 0px !important;

  & > :is([data-side="sidebar"], [data-side="rightbar"]) {
    visibility: hidden;
  }

  & > [data-rightbar-col],
  & > :has([data-sidebar-toggle]):not(:has([data-cr-session-view="review"])) {
    overflow: clip;
    pointer-events: none;
    interactivity: inert;
    visibility: hidden;

    @media (prefers-reduced-motion: no-preference) {
      transition: visibility 0s linear var(--ds-transition-duration-slow, 250ms);
    }
  }

  html[data-platform="darwin"] &:not([data-sidebar-collapsed]) {
    --dsh-frame-leading-clearance: 84px;
  }
}

.cr-split {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.cr-left-rail {
  width: 248px;
  min-width: 210px;
  max-width: 290px;
  border-right: 1px solid var(--cr-border);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cr-rail-section-label {
  padding: 6px 6px 2px;
  font-size: 11px;
  font-weight: 600;
  color: var(--cr-text-muted);
}
.cr-main-pane {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 14px 18px 40px;
}
.cr-review-document {
  container-type: size;
}
.cr-rail-item {
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  border-radius: var(--cr-radius-md);
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 3px;
  transition: background var(--cr-dur-fast) var(--cr-ease), border-color var(--cr-dur-fast) var(--cr-ease);
}
.cr-rail-item:hover {
  background: var(--cr-surface-subtle);
}
.cr-rail-item.is-active {
  background: var(--cr-accent-soft);
  border-color: var(--cr-accent-border);
}

.cr-review-split {
  --cr-proposal-rail-width: min(9.5rem, 28%);
  position: relative;
  isolation: isolate;
}
.cr-proposal-rail {
  flex: 0 0 var(--cr-proposal-rail-width);
  min-width: 0;
}
.cr-proposal-rail-panel {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  z-index: 1;
  inline-size: var(--cr-proposal-rail-width);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-inline-end: 1px solid var(--cr-border);
  background: var(--cr-surface-elevated);
}
.cr-proposal-rail-panel.is-expanded {
  inline-size: min(20rem, 80%);
  box-shadow: 4px 0 18px rgba(0, 0, 0, 0.12);
}
.cr-proposal-rail-toggle {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 4px;
  flex: none;
  padding: 8px 10px;
  border: 0;
  border-bottom: 1px solid var(--cr-border);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  text-align: start;
  cursor: pointer;
  transition: background var(--cr-dur-fast) var(--cr-ease);
}
.cr-proposal-rail-toggle:hover {
  background: var(--cr-surface-subtle);
}
.cr-proposal-rail-toggle:focus-visible {
  outline: 2px solid var(--cr-accent);
  outline-offset: -2px;
}
.cr-proposal-rail-toggle > span:first-child {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cr-proposal-rail-empty {
  padding: 10px;
}
.cr-proposal-rail-list {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 4px;
  min-height: 0;
  padding: 6px;
  overflow: hidden auto;
  overscroll-behavior: contain;
}
.cr-proposal-rail-list .cr-rail-item {
  flex: none;
  gap: 0;
  padding: 7px 8px;
}
.cr-proposal-rail-heading {
  display: grid;
  grid-template-rows: 1fr 0fr;
  min-inline-size: 0;
}
.cr-proposal-rail-title {
  min-block-size: 0;
  min-inline-size: 0;
  overflow: hidden;
  font-size: 12px;
}
.cr-proposal-rail-title-compact {
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cr-proposal-rail-title-expanded {
  white-space: normal;
  overflow-wrap: anywhere;
  opacity: 0;
}
.cr-proposal-rail-summary {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-block-start: 4px;
}
.cr-proposal-rail-summary .cr-badge {
  display: inline-block;
  min-inline-size: 0;
  padding: 1px 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cr-proposal-rail-summary .cr-muted {
  flex: none;
  white-space: nowrap;
}
.cr-proposal-rail-details {
  display: grid;
  grid-template-rows: 0fr;
  line-height: 1.4;
  font-size: 11px;
  opacity: 0;
}
.cr-proposal-rail-details-content {
  min-block-size: 0;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.cr-proposal-rail-details-content > span {
  display: block;
}
.cr-proposal-rail-details-content > span:first-child {
  margin-block-start: 4px;
}
.cr-proposal-rail-panel.is-expanded .cr-proposal-rail-heading {
  grid-template-rows: 0fr 1fr;
}
.cr-proposal-rail-panel.is-expanded .cr-proposal-rail-title-compact {
  opacity: 0;
}
.cr-proposal-rail-panel.is-expanded .cr-proposal-rail-title-expanded {
  opacity: 1;
}
.cr-proposal-rail-panel.is-expanded .cr-proposal-rail-details {
  grid-template-rows: 1fr;
  opacity: 1;
}
@media (prefers-reduced-motion: no-preference) {
  .cr-proposal-rail-panel {
    --cr-proposal-rail-resize-time: 160ms;
    --cr-proposal-rail-fade-time: 110ms;
    transition:
      inline-size var(--cr-proposal-rail-resize-time) var(--cr-ease) var(--cr-proposal-rail-fade-time),
      box-shadow var(--cr-proposal-rail-resize-time) var(--cr-ease) var(--cr-proposal-rail-fade-time);
  }
  .cr-proposal-rail-panel.is-expanded {
    transition-delay: 0s;
  }
  .cr-proposal-rail-heading {
    transition: grid-template-rows var(--cr-proposal-rail-fade-time) var(--cr-ease);
  }
  .cr-proposal-rail-title {
    transition: opacity var(--cr-proposal-rail-fade-time) var(--cr-ease);
  }
  .cr-proposal-rail-details {
    transition: grid-template-rows var(--cr-proposal-rail-fade-time) var(--cr-ease), opacity var(--cr-proposal-rail-fade-time) var(--cr-ease);
  }
  .cr-proposal-rail-panel.is-expanded :is(.cr-proposal-rail-heading, .cr-proposal-rail-title, .cr-proposal-rail-details) {
    transition-delay: var(--cr-proposal-rail-resize-time);
  }
}

/* Word Track-Changes Hunk Cards */
.cr-file-card {
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-md);
  overflow: hidden;
  margin-bottom: 12px;
  background: var(--cr-surface);
}
.cr-file-hdr {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: var(--cr-surface-subtle);
  border-bottom: 1px solid var(--cr-border);
  font-family: var(--cr-font-mono);
  font-size: 12px;
  transition: border-color var(--cr-dur-fast) var(--cr-ease);
}
.cr-file-card.is-collapsed .cr-file-hdr {
  border-bottom-color: transparent;
}
.cr-collapse-body {
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows var(--cr-dur-base) var(--cr-ease), opacity var(--cr-dur-fast) var(--cr-ease);
}
.cr-file-card.is-collapsed .cr-collapse-body {
  grid-template-rows: 0fr;
  opacity: 0;
  pointer-events: none;
}
.cr-collapse-inner {
  min-height: 0;
  overflow: hidden;
}
.cr-hunk-box {
  border-top: 1px solid var(--cr-border);
  transition: opacity var(--cr-dur-fast) var(--cr-ease);
}
.cr-hunk-box:first-child {
  border-top: none;
}
.cr-hunk-box.is-unselected {
  opacity: 0.54;
}
.cr-hunk-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 12px;
  background: var(--cr-surface-subtle);
  border-bottom: 1px solid var(--cr-border);
  font-size: 11.5px;
  color: var(--cr-text-secondary);
}
.cr-diff-table {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--cr-font-mono);
  font-size: 12px;
  line-height: 1.5;
}
.cr-diff-row {
  transition: background var(--cr-dur-fast) var(--cr-ease);
}
.cr-diff-row:hover {
  background: var(--cr-surface-subtle);
}
.cr-diff-add {
  background: color-mix(in srgb, var(--cr-green) 11%, transparent);
}
.cr-diff-add:hover {
  background: color-mix(in srgb, var(--cr-green) 17%, transparent);
}
.cr-diff-add .cr-diff-sign {
  color: var(--cr-green-fg);
  box-shadow: inset 2px 0 0 var(--cr-green);
}
.cr-diff-del {
  background: color-mix(in srgb, var(--cr-red) 10%, transparent);
}
.cr-diff-del:hover {
  background: color-mix(in srgb, var(--cr-red) 16%, transparent);
}
.cr-diff-del .cr-diff-sign {
  color: var(--cr-red-fg);
  box-shadow: inset 2px 0 0 var(--cr-red);
}
.cr-diff-del .cr-diff-code {
  text-decoration: line-through;
  text-decoration-color: color-mix(in srgb, var(--cr-red) 55%, transparent);
}
.cr-diff-ln {
  width: 42px;
  min-width: 42px;
  text-align: right;
  padding: 1px 6px;
  color: var(--cr-text-muted);
  user-select: none;
  border-right: 1px solid var(--cr-border);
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
.cr-review-view-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.cr-review-mode-switch {
  position: relative;
  isolation: isolate;
  display: inline-grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 0;
}
.cr-review-mode-switch::before {
  content: "";
  position: absolute;
  inset-block: 3px;
  inset-inline-start: 3px;
  inline-size: calc(50% - 3px);
  border-radius: var(--cr-radius-sm);
  background: var(--cr-surface-elevated);
  box-shadow: 0 0 0 1px var(--cr-border), 0 1px 2px rgba(0, 0, 0, 0.1);
}
.cr-review-mode-switch.is-second::before {
  inset-inline-start: 50%;
}
.cr-review-mode-switch .cr-tab {
  position: relative;
  padding: 3px 9px;
  white-space: nowrap;
}
.cr-review-mode-switch .cr-tab.is-active {
  background: transparent;
  box-shadow: none;
}
@media (prefers-reduced-motion: no-preference) {
  .cr-review-mode-switch::before {
    transition: inset-inline-start var(--cr-dur-fast) var(--cr-ease);
  }
}
.cr-review-file-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.cr-review-file-path {
  min-width: 0;
  overflow-wrap: anywhere;
}
.cr-diff-line-body {
  min-width: 0;
  overflow-wrap: anywhere;
}
.cr-diff-comparison {
  overflow-x: auto;
}
.cr-diff-comparison:focus-visible {
  outline: 2px solid var(--cr-accent);
  outline-offset: -2px;
}
.cr-diff-table-split {
  table-layout: fixed;
  min-width: 300px;
}
.cr-diff-table-split th {
  width: 50%;
  padding: 4px 8px;
  text-align: left;
  background: var(--cr-surface-subtle);
}
.cr-diff-comparison-cell {
  padding: 0;
  vertical-align: top;
}
.cr-diff-table-split th + th,
.cr-diff-comparison-cell + .cr-diff-comparison-cell {
  border-inline-start: 1px solid var(--cr-border);
}
.cr-diff-comparison-cell.is-empty {
  background: var(--cr-surface-subtle);
}
.cr-diff-comparison-line {
  display: grid;
  grid-template-columns: 6ch 1ch minmax(0, 1fr);
  align-items: start;
  gap: 4px;
}
.cr-diff-comparison-number {
  padding: 1px 4px;
  color: var(--cr-text-muted);
  text-align: right;
  user-select: none;
}
.cr-diff-comparison-sign {
  padding: 1px 0;
  font-weight: 700;
  user-select: none;
}
.cr-diff-comparison-line .cr-diff-code {
  padding: 1px 6px 1px 0;
}

/* Markdown Revision Preview */
.cr-markdown-preview {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
  gap: 8px;
  padding: 10px 12px;
}
.cr-markdown-preview-unified {
  grid-template-columns: minmax(0, 1fr);
}
.cr-markdown-preview-side {
  min-width: 0;
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-sm);
}
.cr-markdown-preview-before {
  --cr-markdown-preview-color: var(--cr-red-fg);
  --cr-markdown-preview-tint: color-mix(in srgb, var(--cr-red) 10%, transparent);
}
.cr-markdown-preview-after {
  --cr-markdown-preview-color: var(--cr-green-fg);
  --cr-markdown-preview-tint: color-mix(in srgb, var(--cr-green) 10%, transparent);
}
.cr-markdown-preview-title {
  padding: 5px 10px;
  border-bottom: 1px solid var(--cr-border);
  background: var(--cr-surface-subtle);
  font-weight: 600;
  font-size: 12px;
}
.cr-markdown-preview-content {
  overflow: auto;
  /* Leave room for file controls and the hunk bar when the preview fills the review pane. */
  max-block-size: max(10rem, calc(100cqb - 6rem));
  padding: 8px;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.cr-markdown-preview-content:focus-visible {
  outline: 2px solid var(--cr-accent);
  outline-offset: -2px;
}
.cr-markdown-preview-block {
  padding-inline: 6px;
  border-inline-start: 3px solid transparent;
}
.cr-markdown-preview-changed {
  border-inline-start-color: var(--cr-markdown-preview-color);
  border-radius: var(--cr-radius-sm);
  background: var(--cr-markdown-preview-tint);
}
.cr-markdown-preview-line {
  display: grid;
  grid-template-columns: 1em minmax(0, 1fr);
  column-gap: 6px;
}
.cr-markdown-preview-sign {
  color: var(--cr-markdown-preview-color);
  font-family: var(--cr-font-mono);
  font-weight: 700;
  padding-block-start: 4px;
  user-select: none;
}
.cr-markdown-preview-block-body {
  grid-column: 2;
}
.cr-markdown-preview-content :is(h1, h2, h3, h4, h5, h6, p, ul, ol, blockquote, pre) {
  margin: 0;
  padding-block: 4px;
}
.cr-markdown-preview-content h1 { font-size: 1.4em; }
.cr-markdown-preview-content h2 { font-size: 1.25em; }
.cr-markdown-preview-content :is(h3, h4, h5, h6) { font-size: 1.08em; }
.cr-markdown-preview-content :is(ul, ol) { padding-inline-start: 22px; }
.cr-markdown-preview-content blockquote {
  border-inline-start: 2px solid var(--cr-border-strong);
  padding-inline-start: 8px;
}
.cr-markdown-preview-content input[type="checkbox"] {
  margin-inline-end: 5px;
}
.cr-markdown-preview-content :is(code, pre) { font-family: var(--cr-font-mono); }
.cr-markdown-preview-content code {
  padding: 1px 4px;
  border-radius: var(--cr-radius-sm);
  background: var(--cr-surface-subtle);
}
.cr-markdown-preview-content pre {
  overflow: auto;
  margin-block: 4px;
  padding: 6px 10px;
  border-radius: var(--cr-radius-sm);
  background: var(--cr-surface-subtle);
}
.cr-markdown-preview-content pre code { padding: 0; background: none; }
.cr-markdown-preview-content a { color: var(--cr-blue-fg); text-decoration: underline; }
.cr-markdown-preview-table { overflow: auto; padding-block: 4px; }
.cr-markdown-preview-table table { border-collapse: collapse; }
.cr-markdown-preview-table :is(th, td) {
  padding: 4px 8px;
  border: 1px solid var(--cr-border);
}
.cr-markdown-preview-image,
.cr-markdown-preview-empty {
  color: var(--cr-text-secondary);
}
.cr-markdown-preview-empty { text-align: center; }

/* Review Actionbar */
.cr-review-actionbar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  min-height: 44px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--cr-border);
  background: var(--cr-surface);
}
.cr-review-action-summary {
  min-width: 0;
  font-size: var(--cr-fs-sm);
  color: var(--cr-text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.cr-review-action-buttons {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

/* Overflow Dropdown */
.cr-menu-wrap {
  position: relative;
  display: inline-flex;
}
.cr-dropdown-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 30;
  min-width: 148px;
  padding: 4px;
  border-radius: var(--cr-radius-md);
  border: 1px solid var(--cr-border-strong);
  background: var(--cr-surface-elevated);
  box-shadow: var(--cr-shadow-md);
  display: flex;
  flex-direction: column;
  gap: 2px;
  animation: cr-pop-in var(--cr-dur-fast) var(--cr-ease);
}
.cr-dropdown-item {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  border: none;
  background: transparent;
  color: var(--cr-text);
  font-family: inherit;
  font-size: 12px;
  padding: 6px 8px;
  border-radius: var(--cr-radius-sm);
  text-align: left;
  cursor: pointer;
  transition: background var(--cr-dur-fast) var(--cr-ease);
}
.cr-dropdown-item:hover:not(:disabled) {
  background: var(--cr-surface-hover);
}
.cr-dropdown-item:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* Archives Document + Right Sticky TOC Layout */
.cr-archive-main {
  container: cr-archive / inline-size;
}
.cr-archive-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--cr-border);
}
.cr-archive-doc-grid {
  display: grid;
  grid-template: "toc" auto "doc" auto / minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
.cr-archive-doc-grid.no-toc {
  grid-template: "doc" auto / minmax(0, 1fr);
}
.cr-archive-doc-grid > :not(.cr-toc-rail) {
  grid-area: doc;
  min-width: 0;
}
.cr-toc-rail {
  grid-area: toc;
  max-block-size: min(16rem, 36dvh);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px;
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-md);
  background: var(--cr-surface);
}
@container cr-archive (min-width: 680px) {
  .cr-archive-doc-grid:not(.no-toc) {
    grid-template: "doc toc" auto / minmax(0, 1fr) 216px;
  }
  .cr-toc-rail {
    position: sticky;
    inset-block-start: 0;
    max-block-size: max(8rem, calc(100dvh - 180px));
  }
}
.cr-toc-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--cr-text-muted);
  margin: 0 0 8px;
  padding: 0 4px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.cr-outline-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cr-outline-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 4px 6px;
  border-radius: var(--cr-radius-sm);
  transition: background var(--cr-dur-fast) var(--cr-ease);
}
.cr-outline-item:hover {
  background: var(--cr-surface-subtle);
}
.cr-outline-actions {
  display: inline-flex;
  gap: 2px;
  opacity: 0;
  transition: opacity var(--cr-dur-fast) var(--cr-ease);
}
.cr-outline-item:hover .cr-outline-actions,
.cr-outline-item:focus-within .cr-outline-actions {
  opacity: 1;
}
@media (hover: none) {
  .cr-outline-actions {
    opacity: 1;
  }
}
.cr-doc-viewer {
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-md);
  overflow: hidden;
  font-family: var(--cr-font-mono);
  font-size: 12px;
  line-height: 1.55;
  background: var(--cr-surface);
}
.cr-doc-line {
  display: flex;
  padding: 1px 10px 1px 0;
  transition: background var(--cr-dur-base) var(--cr-ease);
}
.cr-doc-line:hover {
  background: var(--cr-surface-subtle);
}
.cr-doc-line.is-highlight {
  background: color-mix(in srgb, var(--cr-amber) 14%, transparent);
  animation: cr-highlight-flash 1.2s var(--cr-ease);
}

/* Modals */
.cr-modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.44);
  backdrop-filter: blur(3px);
  -webkit-backdrop-filter: blur(3px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: 16px;
  animation: cr-backdrop-in var(--cr-dur-fast) var(--cr-ease);
}
.cr-modal {
  width: 100%;
  max-width: 600px;
  max-height: 88vh;
  overflow-y: auto;
  background: var(--cr-surface-elevated);
  color: var(--cr-text);
  border: 1px solid var(--cr-border-strong);
  border-radius: var(--cr-radius-lg);
  padding: 18px 20px;
  box-shadow: var(--cr-shadow-lg);
  animation: cr-modal-in var(--cr-dur-base) var(--cr-ease);
}

/* Universal Sliding Segmented Control */
.cr-segmented {
  position: relative;
  isolation: isolate;
}
.cr-segmented-indicator {
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: 0;
  border-radius: var(--cr-radius-sm);
  background: var(--cr-surface-elevated);
  box-shadow: var(--cr-shadow-sm);
  pointer-events: none;
  z-index: 0;
  transition: transform var(--cr-dur-base) var(--cr-ease), width var(--cr-dur-base) var(--cr-ease);
}
.cr-segmented > .cr-tab {
  position: relative;
  z-index: 1;
}
.cr-segmented:has(.cr-segmented-indicator) > .cr-tab.is-active {
  background: transparent;
  box-shadow: none;
}
.cr-segmented.is-sm > .cr-tab {
  padding: 3px 9px;
  font-size: 11.5px;
}

/* Native-grade Select Styling */
.cr-select {
  appearance: none;
  -webkit-appearance: none;
  padding-right: 26px;
  background-image: linear-gradient(45deg, transparent 50%, var(--cr-text-muted) 50%), linear-gradient(135deg, var(--cr-text-muted) 50%, transparent 50%);
  background-position: calc(100% - 13px) 52%, calc(100% - 8px) 52%;
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
}

/* Container-Query Responsive Control Center Nav */
.cr-page {
  container: cr-page / inline-size;
}
.cr-nav-wide {
  display: none;
}
.cr-nav-narrow {
  display: inline-block;
}
@container cr-page (min-width: 640px) {
  .cr-nav-wide {
    display: inline-flex;
  }
  .cr-nav-narrow {
    display: none;
  }
}

/* Tabular Numerals for Metrics & Tables */
.cr-kpi-val,
.cr-table td,
.cr-diff-ln,
.cr-diff-comparison-number {
  font-variant-numeric: tabular-nums;
}

/* Publication-grade Safe Markdown Reading View */
.cr-md-body {
  padding: 16px 20px;
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-md);
  background: var(--cr-surface);
  color: var(--cr-text);
  font-size: 13.5px;
  line-height: 1.7;
  white-space: normal;
  overflow-wrap: anywhere;
}
.cr-md-body.cr-md-inline {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  font-size: 13px;
  line-height: 1.6;
}
.cr-md-body > :first-child { margin-top: 0; }
.cr-md-body > :last-child { margin-bottom: 0; }
.cr-md-body :is(h1, h2, h3, h4, h5, h6) {
  margin: 1.15em 0 0.45em;
  font-weight: 650;
  line-height: 1.35;
  scroll-margin-top: 16px;
  border-radius: var(--cr-radius-sm);
  transition: background var(--cr-dur-base) var(--cr-ease);
}
.cr-md-body h1 { font-size: 1.45em; padding-bottom: 0.3em; border-bottom: 1px solid var(--cr-border); }
.cr-md-body h2 { font-size: 1.22em; }
.cr-md-body h3 { font-size: 1.08em; }
.cr-md-body p { margin: 0.55em 0; }
.cr-md-body :is(ul, ol) { margin: 0.5em 0; padding-inline-start: 22px; }
.cr-md-body li { margin: 0.25em 0; }
.cr-md-body blockquote {
  margin: 0.7em 0;
  padding: 4px 12px;
  border-inline-start: 3px solid var(--cr-accent-border);
  background: var(--cr-surface-subtle);
  border-radius: 0 var(--cr-radius-sm) var(--cr-radius-sm) 0;
  color: var(--cr-text-secondary);
}
.cr-md-body :is(code, pre) { font-family: var(--cr-font-mono); }
.cr-md-body code {
  font-size: 0.9em;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--cr-surface-subtle);
}
.cr-md-body pre {
  margin: 0.65em 0;
  padding: 10px 12px;
  border-radius: var(--cr-radius-sm);
  border: 1px solid var(--cr-border);
  background: var(--cr-surface-subtle);
  overflow-x: auto;
  font-size: 12px;
  line-height: 1.5;
}
.cr-md-body pre code { padding: 0; background: none; font-size: inherit; }
.cr-md-body a { color: var(--cr-blue-fg); text-decoration: underline; text-underline-offset: 2px; }
.cr-md-body hr { border: 0; border-top: 1px solid var(--cr-border); margin: 1em 0; }
.cr-md-heading-highlight {
  background: color-mix(in srgb, var(--cr-amber) 18%, transparent);
  padding-inline: 6px;
  margin-inline: -6px;
  animation: cr-highlight-flash 1.2s var(--cr-ease);
}

/* ScrollSpy Active TOC Item */
.cr-outline-item.is-current {
  background: var(--cr-accent-soft);
  color: var(--cr-accent-text);
}

/* Archives Live Split Edit */
.cr-archive-edit-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  align-items: stretch;
  margin-bottom: 10px;
}
.cr-archive-edit-split .cr-md-body {
  max-height: 420px;
  overflow-y: auto;
}
@container cr-archive (max-width: 720px) {
  .cr-archive-edit-split {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* Precedent Quota Bar */
.cr-quota-bar {
  height: 6px;
  border-radius: var(--cr-radius-pill);
  background: var(--cr-surface-subtle);
  overflow: hidden;
  margin: 6px 0 10px;
}
.cr-quota-fill {
  height: 100%;
  border-radius: var(--cr-radius-pill);
  background: var(--cr-green);
  transition: width var(--cr-dur-base) var(--cr-ease);
}
.cr-quota-fill.is-warn { background: var(--cr-amber); }
.cr-quota-fill.is-exhausted { background: var(--cr-red); }

/* 3-Dot Breathing Typing Indicator for Discussion Drawer */
.cr-typing-dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: 6px;
  vertical-align: middle;
}
.cr-typing-dots > span {
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: currentColor;
  opacity: 0.35;
  animation: cr-dot-pulse 1.2s ease-in-out infinite;
}
.cr-typing-dots > span:nth-child(2) { animation-delay: 0.2s; }
.cr-typing-dots > span:nth-child(3) { animation-delay: 0.4s; }
@keyframes cr-dot-pulse {
  0%, 80%, 100% { opacity: 0.28; transform: scale(0.85); }
  40% { opacity: 1; transform: scale(1.1); }
}

/* Semantic Layout & Typography Helpers */
.cr-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.cr-row-md { display: flex; align-items: center; gap: 8px; min-width: 0; }
.cr-row-wrap { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.cr-row-between { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.cr-row-between-wrap { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.cr-row-grow { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }
.cr-stack { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.cr-stack-sm { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.cr-stack-md { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.cr-doc-title { font-size: var(--cr-fs-lg); font-weight: 600; letter-spacing: -0.01em; }
.cr-rail-title { font-size: var(--cr-fs-sm); font-weight: 600; word-break: break-word; }
.cr-rail-sub { font-size: var(--cr-fs-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cr-mono-meta { font-family: var(--cr-font-mono); font-size: var(--cr-fs-xs); overflow-wrap: anywhere; }
.cr-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.cr-banner-amber {
  margin-bottom: 10px;
  padding: 7px 12px;
  border-radius: var(--cr-radius-sm);
  background: color-mix(in srgb, var(--cr-amber) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--cr-amber) 32%, transparent);
  color: var(--cr-amber-fg);
  font-size: var(--cr-fs-sm);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.cr-card-error {
  border-color: var(--cr-danger-fg);
  color: var(--cr-danger-fg);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cr-notice-col { flex-direction: column; align-items: stretch; }
.cr-copy-pre {
  margin: 6px 0 0;
  padding: 8px 10px;
  background: var(--cr-surface-subtle);
  border: 1px solid var(--cr-border);
  border-radius: var(--cr-radius-sm);
  white-space: pre-wrap;
  font-family: var(--cr-font-mono);
  font-size: var(--cr-fs-xs);
}
.cr-toc-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  text-align: left;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--cr-fs-sm);
}
.cr-toc-btn.is-h1 { font-weight: 600; }
.cr-doc-line-text { padding-left: 10px; white-space: pre-wrap; word-break: break-word; }
.cr-editor-area { min-height: 360px; font-family: var(--cr-font-mono); font-size: var(--cr-fs-sm); }
.cr-editor-area-sm { min-height: 180px; font-family: var(--cr-font-mono); font-size: var(--cr-fs-sm); margin-bottom: 8px; }
.cr-prompt-area { min-height: 120px; margin-bottom: 12px; }
.cr-input-full { width: 100%; margin-bottom: 8px; }
.cr-input-full-lg { width: 100%; margin-bottom: 10px; }
.cr-form-grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 8px; }
.cr-checkbox-label { display: flex; align-items: center; gap: 6px; font-size: var(--cr-fs-sm); cursor: pointer; }
.cr-modal-actions { display: flex; justify-content: flex-end; gap: 8px; }
.cr-divider-item { padding: 8px 0; border-top: 1px solid var(--cr-border); }
.cr-timeline-item { padding: 6px 0; border-top: 1px solid var(--cr-border); font-size: var(--cr-fs-sm); }
.cr-kpi-dot { width: 7px; height: 7px; border-radius: var(--cr-radius-pill); flex: none; }
.cr-kpi-sub-val { font-size: var(--cr-fs-lg); font-weight: 700; font-variant-numeric: tabular-nums; }
.cr-card-toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 14px; }
.cr-mb-sm { margin-bottom: 8px; }
.cr-mb-md { margin-bottom: 10px; }
.cr-mb-lg { margin-bottom: 12px; }
.cr-p-empty { padding: 14px 8px; }

/* Archives Narrow-Container Collapsible Left Rail */
.cr-archive-shell {
  container: cr-archive-shell / inline-size;
}
.cr-archive-split {
  position: relative;
  isolation: isolate;
}
.cr-archive-rail-toggle {
  display: none;
}
.cr-archive-rail-backdrop {
  display: none;
}
@container cr-archive-shell (max-width: 640px) {
  .cr-archive-rail-toggle {
    display: inline-flex;
  }
  .cr-archive-split > .cr-left-rail {
    position: absolute;
    inset-block: 0;
    inset-inline-start: 0;
    z-index: 12;
    width: min(260px, 82%);
    max-width: 82%;
    background: var(--cr-surface-elevated);
    box-shadow: var(--cr-shadow-lg);
    transform: translateX(-104%);
    transition: transform var(--cr-dur-base) var(--cr-ease);
    pointer-events: none;
  }
  .cr-archive-split.is-rail-open > .cr-left-rail {
    transform: translateX(0);
    pointer-events: auto;
  }
  .cr-archive-split.is-rail-open > .cr-archive-rail-backdrop {
    display: block;
    position: absolute;
    inset: 0;
    z-index: 11;
    background: rgba(0, 0, 0, 0.28);
  }
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --cr-dur-fast: 0ms;
    --cr-dur-base: 0ms;
    --cr-dur-slow: 0ms;
  }
  .cr-page-content,
  .cr-view-enter,
  .cr-model-details,
  .cr-tech-details-body,
  .cr-dropdown-menu,
  .cr-modal-backdrop,
  .cr-modal,
  .cr-doc-line.is-highlight,
  .cr-md-heading-highlight,
  .cr-typing-dots > span,
  .cr-skeleton {
    animation: none !important;
  }
}
`
