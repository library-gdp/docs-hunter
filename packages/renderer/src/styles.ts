// Only this stylesheet and the identifier-derived anchors enter the fragment.
// The host sizes its iframe to the full document, not the visible browser window.
export const interactiveStyles = `<style>
body:has(dialog, [popover]) { min-height: 440px }
button, summary { cursor: pointer; font: inherit; color: #075e55 }
button { padding: 3px 9px; border: 1px solid #abd5cd; border-radius: 6px; background: #e6f6f2; overflow-wrap: anywhere }
button:hover, button:focus-visible { background: #c7ece3 }
details { border-bottom: 1px solid #dce5ea; padding: 8px 0 }
summary { font-weight: 600 }
@supports selector(details::details-content) {
  .tabs { display: flex; flex-wrap: wrap; gap: 8px }
  .tabs > details { display: contents }
  .tabs > details > summary { list-style: none; padding: 4px 10px; border-bottom: 2px solid #dce5ea }
  .tabs > details[open] > summary { background: #e6f6f2; border-color: #075e55 }
  .tabs > details::details-content { order: 1; flex-basis: 100%; min-width: 0 }
  .tabs > details:not([open])::details-content { display: none }
}
@media (prefers-reduced-motion: no-preference) {
  dialog[open], :popover-open { animation: reveal 140ms ease-out }
  @keyframes reveal { from { opacity: 0 } }
}
dialog, [popover] {
  box-sizing: border-box; max-width: 96%; max-height: 420px; padding: 16px;
  border: 1px solid #dae2e6; border-radius: 12px; color: #1c3246;
  box-shadow: 0 12px 48px #10293733; overflow: auto; overscroll-behavior: contain;
}
dialog { width: min(940px, 96%) }
dialog::backdrop { background: #10293799 }
dialog > button[command="close"] { position: sticky; top: 0; z-index: 2; margin-right: 10px }
[popover] { width: min(420px, 94%); position-anchor: auto }
@supports (top: anchor(center)) {
  dialog, [popover] {
    inset-block: auto; margin-block: 0;
    top: clamp(8px, calc(anchor(center) - 160px), calc(100% - 428px));
  }
}
pre:has(> code > [data-note]) {
  position: relative; padding: 0 0 5.5rem; margin: 12px 0 0; white-space: normal;
  background: #e7f6f2; color: #12483e; overflow: hidden;
}
pre > code:has(> [data-note]) {
  display: block; max-height: 232px; overflow: auto; background: #202630;
  color: #f1f5fa; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.8;
  counter-reset: line; tab-size: 4; padding: 8px 0;
}
[data-note] {
  display: inline-block; width: 100%; box-sizing: border-box; counter-increment: line;
  min-height: 1.8em; vertical-align: top; padding: 0 10px 0 4.5em; outline-offset: -2px;
}
[data-note]::before { content: counter(line); float: left; margin-left: -4.5em; width: 3.5em; text-align: right; color: #a3bdcf }
[data-note]:is(:hover, :focus) { background: #29475b }
[data-note]:is(:hover, :focus)::after {
  content: attr(data-note); position: absolute; inset: auto 0 0; height: 5.5rem;
  box-sizing: border-box; padding: 10px 14px; overflow: auto; background: #d5f6ec;
  color: #134d44; font: 500 14px/1.55 system-ui, sans-serif; white-space: normal;
}
code:has(> [data-note]:hover) > [data-note]:focus:not(:hover)::after { display: none }
pre .keyword { color: #c4b5fd }
pre .string { color: #86efce }
pre .comment { color: #a3bdcf }
pre .number { color: #fcd489 }
</style>`;
