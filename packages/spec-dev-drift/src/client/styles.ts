export const CODE_RULER_CSS = `
:root {
  --cr-font-sans: var(--dsw-font-family-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif);
  --cr-font-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --cr-green-fg: #15803d;
  --cr-amber-fg: #b45309;
  --cr-red-fg: #b91c1c;
  --cr-blue-fg: #1d4ed8;
  --cr-danger-fg: #dc2626;
  --cr-accent: #2563eb;
  --cr-surface-elevated: var(--dsw-alias-bg-layer1, #ffffff);
}
@media (prefers-color-scheme: dark) {
  :root {
    --cr-green-fg: #4ade80;
    --cr-amber-fg: #fbbf24;
    --cr-red-fg: #f87171;
    --cr-blue-fg: #60a5fa;
    --cr-danger-fg: #f87171;
    --cr-accent: #60a5fa;
    --cr-surface-elevated: var(--dsw-alias-bg-layer1, #1e2430);
  }
}
.cr-page {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  min-height: 0;
  padding: 20px clamp(12px, 3vw, 24px) 20px;
  max-width: 1120px;
  margin: 0 auto;
  color: var(--dsw-alias-text-primary, #1f2328);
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
.cr-header {
  display: flex;
  flex: none;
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
  flex-wrap: wrap;
  min-width: 0;
  align-items: center;
  gap: 10px;
}
.cr-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
.cr-page-select {
  max-width: 100%;
}
.cr-page-content {
  flex: 1 1 0%;
  min-height: 0;
  min-width: 0;
  overflow: auto;
  overscroll-behavior: contain;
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
.cr-path-badge {
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: inline-block;
  vertical-align: middle;
  font-family: var(--cr-font-mono);
}
.cr-badge-green {
  background: rgba(22, 163, 74, 0.14);
  border-color: rgba(22, 163, 74, 0.38);
  color: var(--cr-green-fg);
}
.cr-badge-amber {
  background: rgba(217, 119, 6, 0.15);
  border-color: rgba(217, 119, 6, 0.38);
  color: var(--cr-amber-fg);
}
.cr-badge-red {
  background: rgba(220, 38, 38, 0.14);
  border-color: rgba(220, 38, 38, 0.38);
  color: var(--cr-red-fg);
}
.cr-badge-blue {
  background: rgba(37, 99, 235, 0.14);
  border-color: rgba(37, 99, 235, 0.36);
  color: var(--cr-blue-fg);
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
  background: var(--cr-surface-elevated);
  color: var(--dsw-alias-text-primary, #1f2328);
  box-shadow: 0 1px 2px rgba(0,0,0,0.08);
}
.cr-tab:focus-visible, .cr-btn:focus-visible, .cr-rail-item:focus-visible, .cr-composer-pill:focus-visible, .cr-select:focus-visible, .cr-input:focus-visible, .cr-textarea:focus-visible {
  outline: 2px solid var(--cr-accent);
  outline-offset: 1px;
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
.cr-role-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr));
  align-items: start;
  gap: 12px;
}
.cr-role-grid > .cr-card {
  min-width: 0;
  margin-bottom: 0;
  overflow-wrap: anywhere;
}
.cr-role-grid .cr-card-title {
  flex-wrap: wrap;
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
.cr-field-row, .cr-model-field {
  padding: 8px 0;
  border-top: 1px dashed var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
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
.cr-label-col {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: min(100%, 160px);
}
.cr-audit-triggers {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  overflow-wrap: anywhere;
}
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
  background: rgba(220, 38, 38, 0.14);
  border-color: rgba(220, 38, 38, 0.38);
  color: var(--cr-danger-fg);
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
  background: rgba(37, 99, 235, 0.14);
  border-color: rgba(37, 99, 235, 0.45);
  color: var(--cr-accent);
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
.cr-composer-pill.is-pending {
  background: rgba(245, 158, 11, 0.18);
  border-color: rgba(217, 119, 6, 0.48);
  color: var(--cr-amber-fg, #92400e);
}
.cr-composer-pill.is-pending .cr-dot {
  opacity: 1;
}
@media (prefers-color-scheme: dark) {
  .cr-composer-pill.is-pending {
    color: var(--cr-amber-fg, #fbbf24);
  }
}

/* Switch */
.cr-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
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
  font-family: var(--cr-font-sans);
  -webkit-font-smoothing: antialiased;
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
  padding-bottom: 16px;
}
[data-conversation-content]:has([data-cr-session-view="review"]) > [data-width-handle] {
  display: none;
}

.cr-composer-disclosure {
  display: none;
}
[data-conversation-scroll]:has(> [data-slot="conversation.session"] [data-cr-session-view]) {
  & > [data-slot="conversation.session"] > :has(> [data-slot="conversation.view"] [data-cr-session-view]) {
    flex: 1 1 0;
    min-height: 0;
    overflow: hidden;
  }
  & > [data-composer-seat] {
    position: relative;
    inset: auto;
    flex: none;
    margin-top: 0;
    background: transparent;

    &:has([data-cr-composer-disclosure]) {
      min-block-size: 26px;
    }
  }

  /* Float the native input stack; alternate composers such as approval cards stay in flow. */
  & > [data-composer-seat] :has(> [data-slot="conversation.input.dock"] [data-cr-composer-disclosure]) {
    --cr-composer-motion: 0ms;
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
      color: var(--dsw-alias-text-secondary, #59636e);
      cursor: pointer;
      pointer-events: auto;
      transition: opacity var(--cr-composer-motion) ease;
    }

    & .cr-composer-disclosure:focus-visible {
      color: var(--dsw-alias-text-primary, #1f2328);
      outline: none;
    }

    & .cr-composer-disclosure[aria-expanded="true"] {
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transition: opacity var(--cr-composer-motion) ease, visibility 0s linear var(--cr-composer-motion);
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
      transition: opacity var(--cr-composer-motion) ease, transform var(--cr-composer-motion) ease-out, visibility 0s;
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

.cr-review-split {
  --cr-proposal-rail-width: min(9.5rem, 30%);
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
  border-inline-end: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
  background: var(--cr-surface-elevated);
}
.cr-proposal-rail-panel.is-expanded {
  inline-size: min(21rem, 80%);
  box-shadow: 3px 0 14px rgba(0,0,0,0.13);
}
.cr-proposal-rail-toggle {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 4px;
  flex: none;
  padding: 8px 10px;
  border: 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.2));
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-align: start;
  cursor: pointer;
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
  padding: 8px 10px;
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
  padding: 6px;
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
  padding: 0 5px;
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
    --cr-proposal-rail-resize-time: 150ms;
    --cr-proposal-rail-fade-time: 110ms;
    transition:
      inline-size var(--cr-proposal-rail-resize-time) ease var(--cr-proposal-rail-fade-time),
      box-shadow var(--cr-proposal-rail-resize-time) ease var(--cr-proposal-rail-fade-time);
  }
  .cr-proposal-rail-panel.is-expanded {
    transition-delay: 0s;
  }
  .cr-proposal-rail-heading {
    transition: grid-template-rows var(--cr-proposal-rail-fade-time) ease;
  }
  .cr-proposal-rail-title {
    transition: opacity var(--cr-proposal-rail-fade-time) ease;
  }
  .cr-proposal-rail-details {
    transition: grid-template-rows var(--cr-proposal-rail-fade-time) ease, opacity var(--cr-proposal-rail-fade-time) ease;
  }
  .cr-proposal-rail-panel.is-expanded :is(.cr-proposal-rail-heading, .cr-proposal-rail-title, .cr-proposal-rail-details) {
    transition-delay: var(--cr-proposal-rail-resize-time);
  }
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
  font-family: var(--cr-font-mono);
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
  font-family: var(--cr-font-mono);
  font-size: 11px;
}
.cr-diff-table {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--cr-font-mono);
  font-size: 12px;
  line-height: 1.45;
}
.cr-diff-row {
  transition: background 0.1s;
}
.cr-diff-row:hover {
  background: rgba(128, 128, 128, 0.07);
}
.cr-diff-add:hover {
  background: rgba(22, 163, 74, 0.18);
}
.cr-diff-del:hover {
  background: rgba(220, 38, 38, 0.17);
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
  border-radius: 7px;
  background: var(--cr-surface-elevated);
  box-shadow: 0 1px 2px rgba(0,0,0,0.1);
}
.cr-review-mode-switch.is-second::before {
  inset-inline-start: 50%;
}
.cr-review-mode-switch .cr-tab {
  position: relative;
  padding-inline: 9px;
  white-space: nowrap;
}
.cr-review-mode-switch .cr-tab.is-active {
  background: transparent;
  box-shadow: none;
}
@media (prefers-reduced-motion: no-preference) {
  .cr-review-mode-switch::before {
    transition: inset-inline-start 160ms ease;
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
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.08));
}
.cr-diff-comparison-cell {
  padding: 0;
  vertical-align: top;
}
.cr-diff-table-split th + th,
.cr-diff-comparison-cell + .cr-diff-comparison-cell {
  border-inline-start: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
}
.cr-diff-comparison-cell.is-empty {
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.06));
}
.cr-diff-comparison-line {
  display: grid;
  grid-template-columns: 6ch 1ch minmax(0, 1fr);
  align-items: start;
  gap: 4px;
}
.cr-diff-comparison-number {
  padding: 1px 4px;
  color: var(--dsw-alias-text-tertiary, #6e7781);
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
.cr-markdown-preview {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
  gap: 8px;
  padding: 8px 12px;
}
.cr-markdown-preview-unified {
  grid-template-columns: minmax(0, 1fr);
}
.cr-markdown-preview-side {
  min-width: 0;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  border-radius: 6px;
}
.cr-markdown-preview-before {
  --cr-markdown-preview-color: var(--cr-red-fg);
  --cr-markdown-preview-tint: rgba(220,38,38,0.10);
}
.cr-markdown-preview-after {
  --cr-markdown-preview-color: var(--cr-green-fg);
  --cr-markdown-preview-tint: rgba(22,163,74,0.10);
}
.cr-markdown-preview-title {
  padding: 5px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.08));
  font-weight: 600;
}
.cr-markdown-preview-content {
  overflow: auto;
  max-height: min(56vh, 420px);
  padding: 6px;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.cr-markdown-preview-content:focus-visible {
  outline: 2px solid var(--cr-accent);
  outline-offset: -2px;
}
.cr-markdown-preview-block {
  padding-inline: 5px;
  border-inline-start: 3px solid transparent;
}
.cr-markdown-preview-changed {
  border-inline-start-color: var(--cr-markdown-preview-color);
  border-radius: 4px;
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
  border-inline-start: 2px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3));
  padding-inline-start: 8px;
}
.cr-markdown-preview-content input[type="checkbox"] {
  margin-inline-end: 5px;
}
.cr-markdown-preview-content :is(code, pre) { font-family: var(--cr-font-mono); }
.cr-markdown-preview-content code {
  padding: 1px 3px;
  border-radius: 3px;
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.08));
}
.cr-markdown-preview-content pre {
  overflow: auto;
  margin-block: 4px;
  padding: 4px 8px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer2, rgba(128,128,128,0.08));
}
.cr-markdown-preview-content pre code { padding: 0; background: none; }
.cr-markdown-preview-content a { color: var(--cr-blue-fg); text-decoration: underline; }
.cr-markdown-preview-table { overflow: auto; padding-block: 4px; }
.cr-markdown-preview-table table { border-collapse: collapse; }
.cr-markdown-preview-table :is(th, td) {
  padding: 3px 7px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
}
.cr-markdown-preview-image,
.cr-markdown-preview-empty {
  color: var(--dsw-alias-text-secondary, #59636e);
}
.cr-markdown-preview-empty { text-align: center; }
.cr-review-actionbar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  padding: 6px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25));
  background: var(--dsw-alias-bg-layer1, transparent);
}
.cr-review-action-summary {
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
}
.cr-review-action-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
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
  font-family: var(--cr-font-mono);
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
  background: rgba(0,0,0,0.46);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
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
  background: var(--cr-surface-elevated);
  color: var(--dsw-alias-text-primary, #1f2328);
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3));
  border-radius: 14px;
  padding: 16px 18px;
  box-shadow: 0 12px 32px rgba(0,0,0,0.28);
}
`
