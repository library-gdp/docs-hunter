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

const diagramExample = skill.split("```html\n")[2].split("\n```")[0];
const graph = { title: "Flow", nodes: [["a", "Start"], ["b", "End"]], edges: [["a", "b"]] };
const diagram = (data: object) => '<div class="diagram">' + JSON.stringify(data) + '</div>';

it("lays out the skill's diagrams as separate SVGs with one offline viewer", () => {
  const html = validateHtml(diagramExample + example + diagramExample)!;
  expect(html.match(/<div class="diagram">/g)).toHaveLength(2);
  expect(html).toContain("API → Worker (Queue)");
  expect(html).toContain('marker-end="url(#DH-arrow-1-LR)"');
  expect(html).toContain('marker-end="url(#DH-arrow-2-LR)"');
  expect(html).toContain('style="anchor-name:--dh-build"');
  expect(html.match(/<script\b/g)).toHaveLength(1);
  expect(html).toContain("svg-pan-zoom v");
  expect(html).not.toMatch(/<(?:script|link|image|img|iframe)\b[^>]*\s(?:src|href)=/i);
  expect(validateHtml(example)).not.toContain("<script");
});

it("keeps label text out of markup and the executable module", () => {
  const text = "&lt;/text&gt;&lt;script&gt;bad()&lt;/script&gt;";
  const html = validateHtml(diagram({
    title: text, nodes: [["a", text], ["b", "A &amp; B"]], edges: [["a", "b", text]],
  }))!;
  expect(html).toContain(text);
  expect(html).toContain("A &amp; B");
  expect(html).not.toContain("<script>bad()");
  const module = (document: string) => document.slice(document.indexOf("<script"));
  expect(module(html)).toBe(module(validateHtml(diagram(graph))!));
});

it("connects both ends of a retry loop to the node", () => {
  const html = validateHtml(diagram({ title: "Retry", nodes: [["a", "Run"]], edges: [["a", "a", "retry"]] }))!;
  const path = html.match(/<path d="M(\d+),(\d+) Q[^"]+ L(\d+),(\d+)" marker-end/)!;
  expect(path[1]).not.toBe(path[3]);
  expect(path[2]).toBe(path[4]);
});

it("scopes IDs to their graph and keeps parallel connections", () => {
  const input = diagram({
    title: "Calls", direction: "TB", nodes: [["constructor", "A"], ["toString", "B"]],
    edges: [["constructor", "toString", "path 1"], ["constructor", "toString", "path 2"]],
  });
  const html = validateHtml(input + input)!;
  expect(html).toContain("A → B (path 1), A → B (path 2)");
  expect(html.match(/marker-end=/g)).toHaveLength(4);
});

it("rejects untrusted diagram markup, invalid graphs and excessive input", () => {
  for (const html of [
    '<div class="diagram">not JSON</div>',
    '<div class="diagram"><span>{}</span></div>',
    diagram(graph).replace("{", " ".repeat(16384) + "{"),
    diagram(graph).replace("<div ", '<div id="bad" popover '),
    diagram(graph).replace("<div ", '<div onclick="bad()" '),
    diagram(graph).replace("Start", "<svg onload='bad()'></svg>"),
    diagram(graph).replace("Start", "<script>bad()</script>"),
    diagram({ ...graph, src: "https://example.org" }),
    diagram({ ...graph, direction: "bad" }),
    diagram({ ...graph, title: " " }),
    diagram({ ...graph, nodes: [] }),
    diagram({ ...graph, nodes: [...graph.nodes, ["a", "again"]] }),
    diagram({ ...graph, nodes: [["a!", "bad id"]] }),
    diagram({ ...graph, edges: [["a", "unknown"]] }),
    diagram({ ...graph, edges: [["a", "b", "x".repeat(49)]] }),
    diagram({ ...graph, nodes: Array.from({ length: 41 }, (_, i) => ["n" + i, "node"]), edges: [] }),
    diagram({ ...graph, edges: Array(61).fill(["a", "b"]) }),
    diagram(graph).repeat(9),
  ]) expect(validateHtml(html), html).toBeNull();
});
