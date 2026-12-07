export const REVIEW_ANNOTATION_CSS = `
.cr-review-document { min-width: 0; }
.cr-review-selectable, .cr-review-mark {
  user-select: text;
  -webkit-user-select: text;
}
[data-cr-mark-color="0"] { --cr-mark-color: #d5a532; }
[data-cr-mark-color="1"] { --cr-mark-color: #46a9a0; }
[data-cr-mark-color="2"] { --cr-mark-color: #a77bdd; }
[data-cr-mark-color="3"] { --cr-mark-color: #df7e79; }
[data-cr-mark-color="4"] { --cr-mark-color: #6b9ce3; }
[data-cr-mark-color="5"] { --cr-mark-color: #87aa53; }
[data-cr-mark-color="6"] { --cr-mark-color: #d68c56; }
[data-cr-mark-color="7"] { --cr-mark-color: #cb77a4; }
body[data-ds-dark-theme] [data-cr-mark-color="0"] { --cr-mark-color: #e5b94c; }
body[data-ds-dark-theme] [data-cr-mark-color="1"] { --cr-mark-color: #58c4ba; }
body[data-ds-dark-theme] [data-cr-mark-color="2"] { --cr-mark-color: #be95f0; }
body[data-ds-dark-theme] [data-cr-mark-color="3"] { --cr-mark-color: #f0918c; }
body[data-ds-dark-theme] [data-cr-mark-color="4"] { --cr-mark-color: #82b1f5; }
body[data-ds-dark-theme] [data-cr-mark-color="5"] { --cr-mark-color: #9ec267; }
body[data-ds-dark-theme] [data-cr-mark-color="6"] { --cr-mark-color: #e8a16b; }
body[data-ds-dark-theme] [data-cr-mark-color="7"] { --cr-mark-color: #e08db8; }
.cr-review-mark {
  --cr-mark-fill: 30%;
  border-radius: 3px;
  color: inherit;
  background: color-mix(in srgb, var(--cr-mark-color, #d5a532) var(--cr-mark-fill), transparent);
  text-decoration: underline dotted color-mix(in srgb, var(--cr-mark-color) 70%, currentColor);
  text-underline-offset: 3px;
  cursor: pointer;
  transition: background var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-review-mark:hover { --cr-mark-fill: 44%; }
.cr-review-mark.is-processing {
  animation: cr-review-mark-breathe 1.6s ease-in-out infinite alternate;
}
@keyframes cr-review-mark-breathe {
  from { background-color: color-mix(in srgb, var(--cr-mark-color) 22%, transparent); }
  to { background-color: color-mix(in srgb, var(--cr-mark-color) 62%, transparent); }
}
.cr-review-mark-number {
  appearance: none;
  display: inline-flex;
  position: relative;
  vertical-align: super;
  justify-content: center;
  align-items: center;
  min-width: 1.35em;
  height: 1.35em;
  padding-inline: 0.26em;
  margin-inline: 0.12em;
  border: 0;
  border-radius: var(--cr-radius-pill, 999px);
  background: color-mix(in srgb, var(--cr-mark-color, #d5a532) 36%, var(--cr-surface-elevated));
  color: var(--cr-text);
  font: 650 0.67em/1 var(--cr-font-sans);
  user-select: none;
  cursor: pointer;
  transition: transform var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-review-mark-number:hover { transform: scale(1.1); }
.cr-review-mark-number::before { content: attr(data-cr-mark-number); }
.cr-review-mark-number:focus-visible,
.cr-review-selection-menu button:focus-visible {
  outline: 2px solid var(--cr-accent);
  outline-offset: 1px;
}
.cr-review-selection-menu, .cr-review-note-popup {
  position: fixed;
  z-index: 30;
  color: var(--cr-text);
  background: var(--cr-surface-elevated);
  border: 1px solid var(--cr-border-strong);
  border-radius: var(--cr-radius-md, 10px);
  box-shadow: var(--cr-shadow-md, 0 6px 24px rgba(15, 23, 42, 0.18));
  animation: cr-pop-in var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-review-selection-menu {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 2px;
  padding: 3px;
}
.cr-review-selection-menu button {
  appearance: none;
  min-height: 28px;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--cr-radius-sm, 6px);
  color: inherit;
  background: transparent;
  cursor: pointer;
  font: 550 12px var(--cr-font-sans);
  transition: background var(--cr-dur-fast, 140ms) var(--cr-ease, ease), transform var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-review-selection-menu button:hover {
  background: var(--cr-surface-hover);
}
.cr-review-selection-menu button:active {
  transform: scale(0.96);
}
.cr-review-note-popup {
  display: grid;
  gap: 8px;
  padding: 10px;
  max-height: calc(100vh - 16px);
  overflow: auto;
}
.cr-review-note-popup .cr-textarea {
  width: 100%;
  min-height: 72px;
  max-height: 160px;
  resize: vertical;
}
.cr-review-note-heading, .cr-review-note-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.cr-review-note-heading { justify-content: space-between; }
.cr-review-note-actions .cr-btn-primary { margin-inline-start: auto; }
.cr-review-note-error { color: var(--cr-danger-fg); font-size: 11px; overflow-wrap: anywhere; }
.cr-review-legacy-notes { display: flex; flex-wrap: wrap; gap: 5px; padding: 6px 12px; }
.cr-review-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 14px;
  font-size: 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--cr-green) 24%, transparent);
  background: color-mix(in srgb, var(--cr-green) 10%, transparent);
  animation: cr-fade-up var(--cr-dur-fast, 140ms) var(--cr-ease, ease);
}
.cr-review-notice.is-error {
  border-bottom-color: color-mix(in srgb, var(--cr-red) 24%, transparent);
  background: color-mix(in srgb, var(--cr-red) 10%, transparent);
  color: var(--cr-red-fg);
}
::highlight(cr-review-reveal) {
  color: transparent;
  background-color: transparent;
  text-shadow: none;
  text-decoration: none;
}
@media (prefers-reduced-motion: reduce) {
  .cr-review-mark.is-processing {
    animation: none;
    --cr-mark-fill: 55%;
  }
  .cr-review-selection-menu,
  .cr-review-note-popup,
  .cr-review-notice {
    animation: none;
  }
}
`
