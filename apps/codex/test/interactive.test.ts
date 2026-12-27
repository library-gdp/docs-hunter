import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { validateHtml } from "@hunter/renderer";

const skill = readFileSync(new URL("../agents/.agents/skills/render/SKILL.md", import.meta.url), "utf8");
const example = skill.split("```html\n")[1].split("\n```")[0];

it("publishes the skill's example with trusted styling and focusable line notes", () => {
  const html = validateHtml(example);
  expect(html).toContain("<style>");
  expect(html).toContain('style="anchor-name:--dh-build"');
  expect(html).toContain('style="position-anchor:--dh-build"');
  expect(html).toContain('tabindex="0" aria-description="Run this script with sh."');
  expect(html).toContain("set -eu</span>\n</code>");
  expect(validateHtml("<p>ordinary</p>")).toBe("<p>ordinary</p>");
});

it("keeps escaped code and note text inert through parsing and serialization", () => {
  const html = validateHtml(
    '<pre><code><span data-note="&quot; onclick=&quot;bad">&lt;script&gt;</span>\n' +
    '<span data-note="blank"></span>\n<span data-note="output">  <span class="keyword">echo</span> &amp;</span></code></pre>',
  );
  expect(html).toContain('data-note="&quot; onclick=&quot;bad"');
  expect(html).toContain("&lt;script&gt;</span>\n");
  expect(html).toContain('>  <span class="keyword">echo</span> &amp;');
});

it("rejects invalid control relationships and untrusted attributes and styles", () => {
  for (const html of [
    example + example,
    example.replace('id="build"', 'id="other"'),
    example.replace('id="build"', 'id="build;display:none"'),
    example.replace('command="close"', 'command="--custom"'),
    example.replace('command="close"', 'command="show-modal"'),
    example.replace('command="close"', 'command="close" onclick="bad()"'),
    example.replace("<dialog ", '<dialog open '),
    example.replace("<button ", '<button formaction="https://example.org" '),
    example.replace("<button ", '<button style="color:red" '),
    example.replace("<button ", '<button popovertarget="build" '),
    '<style>@import "https://example.org";</style>',
    '<style>p { color: red }</style><p>x</p>',
    '<button popovertarget="note">Help</button><div id="note">unlinked</div>',
    '<button popovertarget="note">Help</button><div id="note" popover onbeforetoggle="bad()">X</div>',
    '<span data-note="outside code">x</span>',
    '<pre><code><span data-note=" ">x</span></code></pre>',
    '<span class="arbitrary">x</span>',
    '<details><summary onmouseover="bad()">More</summary></details>',
    '<details><p>missing summary</p></details>',
    '<div class="tabs"><details><summary>missing name</summary></details></div>',
    '<summary>unattached</summary>',
  ]) expect(validateHtml(html), html).toBeNull();
});
