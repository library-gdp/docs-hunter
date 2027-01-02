// The renderer supplies fixed styles and identifier-derived anchors.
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

export const diagramStyles = `<style>
.diagram {
  container-type: inline-size;
  margin: 18px 0; color: #203746; font: 14px/1.5 system-ui, sans-serif;
  background: #fff; border: 1px solid #d1dfe5; border-radius: 14px; overflow: hidden;
}
.diagram-bar {
  display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center;
  justify-content: space-between; padding: 10px 14px; border-bottom: 1px solid #dce6eb;
}
.diagram-bar strong { font-size: 15px; overflow-wrap: anywhere }
.diagram-controls:not([hidden]) { display: flex; align-items: center; gap: 4px; margin-left: auto }
.diagram-controls output { min-width: 4em; font: 600 13px system-ui; text-align: center; font-variant-numeric: tabular-nums }
.diagram-controls button {
  background: #fff; color: #224357; font: 500 20px/1 system-ui; cursor: pointer;
  padding: 0; min-width: 34px; height: 34px; border: 1px solid #cfdee4; border-radius: 8px;
}
.diagram-controls button:last-child { font: 600 13px system-ui; margin-left: 4px; padding: 0 10px }
.diagram-controls button:hover { background: #e5f5f1; color: #065f55; border-color: #74b7aa }
.diagram :focus-visible { outline: 2px solid #08796a; outline-offset: -2px }
.diagram svg {
  display: block; background: radial-gradient(#dce6eb 1px, transparent 1px) center / 16px 16px #f7fafb;
  font: 600 15px system-ui, sans-serif; text-anchor: middle; fill: #203746;
}
.diagram svg[tabindex] { cursor: grab; touch-action: none; user-select: none }
.diagram svg[tabindex]:active { cursor: grabbing }
.diagram svg + svg { display: none }
@container (max-width: 480px) {
  .diagram svg:has(+ svg) { display: none }
  .diagram svg + svg { display: block }
  .diagram-bar { padding: 10px }
}
.diagram .links { stroke: #557487; stroke-width: 1.6; stroke-linejoin: round; fill: none }
.diagram rect { fill: white; stroke: #a6bdcd; stroke-width: 1.5 }
.diagram .start rect { fill: #d8f5eb; stroke: #31947e }
.diagram .start text { fill: #075749 }
.diagram .end rect { fill: #24475b; stroke: #24475b }
.diagram .end text { fill: white }
.diagram .labels rect { fill: #f7fafb; stroke: #dce6eb; stroke-width: 1 }
.diagram .labels text { font-size: 13px; font-weight: 500; fill: #354f61 }
.diagram-hint { font-size: 12px; padding: 7px 14px; color: #546877; border-top: 1px solid #dce6eb }
@media print {
  .diagram { break-inside: avoid }
  .diagram .diagram-controls, .diagram-hint { display: none }
}
</style>`;
