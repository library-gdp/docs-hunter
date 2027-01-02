import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Graph, layout, type EdgeLabel, type GraphLabel, type NodeLabel, type Point } from "@dagrejs/dagre";
import { z } from "zod";
import { diagramStyles } from "./styles";

// Keep even IDs such as "constructor" distinct from graphlib's object keys.
const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/).transform(value => "node-" + value);
const label = z.string().trim().min(1).max(48).regex(/^[^\x00-\x1f]+$/);
const diagram = z.strictObject({
  title: label,
  direction: z.enum(["LR", "TB"]).default("LR"),
  nodes: z.array(z.tuple([id, label])).min(1).max(40),
  edges: z.array(z.union([z.tuple([id, id]), z.tuple([id, id, label])])).max(60),
});
type Diagram = z.infer<typeof diagram>;

// Labels only enter text nodes. Coordinates, classes and marker IDs are generated here.
function escapeText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

// Estimate text dimensions without installing browser fonts in the publishing container.
function textBox(text: string, edge = false) {
  const size = edge ? 13 : 15;
  const lineHeight = size + 6;
  const lines: string[] = [];
  const measure = (line: string) => {
    let width = 0;
    for (const char of line) width += /[ -~]/.test(char) && !/[MW@%]/.test(char) ? 0.65 : 1;
    return Math.ceil(width * size);
  };
  let line = "";
  for (const char of text) {
    if (measure(line + char) > 174) {
      const space = line.lastIndexOf(" ");
      const split = space > line.length / 2 ? space : line.length;
      lines.push(line.slice(0, split));
      line = line.slice(split).trimStart();
    }
    line += char;
  }
  lines.push(line.trim());
  const width = Math.max(edge ? 0 : 100, ...lines.map(row => measure(row) + (edge ? 16 : 36)));
  const height = lines.length * lineHeight + (edge ? 5 : 32);
  const content = lines.map((row, i) =>
    `<text y="${(i - (lines.length - 1) / 2) * lineHeight}" dy=".35em">${escapeText(row)}</text>`).join("");
  const rect = `<rect x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" rx="${edge ? 6 : 11}"/>`;
  return { width, height, markup: rect + content };
}

function path(points: Point[]) {
  const coord = ({ x, y }: Point) => Math.round(x) + "," + Math.round(y);
  let d = "M" + coord(points[0]);
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    d += ` Q${coord(a)} ${coord({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })}`;
  }
  return d + " L" + coord(points.at(-1)!);
}

function drawing({ direction, nodes, edges }: Diagram, index: number) {
  const graph = new Graph<GraphLabel, NodeLabel, EdgeLabel>({ multigraph: true });
  graph.setGraph({ rankdir: direction, ranksep: 56, nodesep: 32, marginx: 32, marginy: 32 });
  for (const [id, text] of nodes) {
    if (graph.hasNode(id)) throw Error("Duplicate node");
    graph.setNode(id, textBox(text));
  }
  for (const [i, [from, to, text]] of edges.entries()) {
    if (!graph.hasNode(from) || !graph.hasNode(to)) throw Error("Unknown node");
    const box = text ? textBox(text, true) : {};
    graph.setEdge(from, to, { ...box, labelpos: "c" }, String(i));
  }
  layout(graph);
  const { width, height } = graph.graph();
  if (!width || !height) throw Error("Missing diagram dimensions");
  const marker = `DH-arrow-${index}-${direction}`;
  const paths: string[] = [], labels: string[] = [];
  for (const key of graph.edges()) {
    const edge = graph.edge(key);
    paths.push(`<path d="${path(edge.points!)}" marker-end="url(#${marker})"/>`);
    if (edge.markup) {
      labels.push(`<g transform="translate(${edge.x} ${edge.y})">${edge.markup}</g>`);
    }
  }
  const boxes = nodes.map(([id]) => {
    const { x, y, markup } = graph.node(id);
    const role = !graph.inEdges(id)?.length ? "start" : !graph.outEdges(id)?.length ? "end" : "step";
    return `<g class="${role}" transform="translate(${x} ${y})">${markup}</g>`;
  });
  const names = new Map(nodes);
  const description = edges.map(([a, b, text]) =>
    `${names.get(a)} → ${names.get(b)}${text ? " (" + text + ")" : ""}`);
  for (const [id, text] of nodes) if (!graph.nodeEdges(id)?.length) description.push(text);
  const displayHeight = Math.min(460, Math.max(166, height));
  const svg = `<svg role="img" aria-labelledby="DH-title-${index}" width="100%" height="${displayHeight}" viewBox="0 0 ${width} ${height}">
    <desc>${escapeText(description.join(", "))}</desc>
    <defs><marker id="${marker}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
      <path d="M0 0L8 4L0 8L2 4Z" fill="#557487"/>
    </marker></defs>
    <g class="svg-pan-zoom_viewport">
      <g class="links">${paths.join("")}</g>
      <g class="labels">${labels.join("")}</g>
      ${boxes.join("")}
    </g>
  </svg>`;
  return { svg, width, mobileScale: Math.min(360 / width, displayHeight / height) };
}

export function renderDiagram(source: string, index: number) {
  if (source.length > 16384) throw Error("Diagram too large");
  const data = diagram.parse(JSON.parse(source));
  const main = drawing(data, index);
  let svg = main.svg;
  // A wide flow shrinks its labels on a phone. Keep a vertical layout only if it helps.
  if (data.direction === "LR" && main.width > 450) {
    const vertical = drawing({ ...data, direction: "TB" }, index);
    if (vertical.mobileScale > main.mobileScale * 1.2) svg += vertical.svg;
  }
  return `<div class="diagram-bar">
    <strong id="DH-title-${index}">${escapeText(data.title)}</strong>
    <div class="diagram-controls" hidden>
      <button type="button" aria-label="축소">−</button>
      <output aria-label="확대 비율">100%</output>
      <button type="button" aria-label="확대">+</button>
      <button type="button" aria-label="전체 보기">전체 보기</button>
    </div>
  </div>
  ${svg}
  <div class="diagram-hint" hidden>드래그 또는 방향키로 이동 · Ctrl + 휠로 확대 및 축소</div>`;
}

let viewer: string | undefined;

// The standalone module is identical for every document, including its library license.
// Neither the model's HTML nor any graph data is interpolated into executable code.
export function withDiagramViewer(content: string) {
  if (!viewer) {
    const require = createRequire(import.meta.url);
    const license = readFileSync(require.resolve("svg-pan-zoom/LICENSE"), "utf8");
    const library = readFileSync(require.resolve("svg-pan-zoom/dist/svg-pan-zoom.min.js"), "utf8");
    const controls = readFileSync(new URL("./diagram-viewer.js", import.meta.url), "utf8");
    viewer = `<script type="module" data-diagrams>/*${license}*/
${library}
${controls}
mountDiagrams(document, window.svgPanZoom);
</script>`;
  }
  return '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    diagramStyles + content + viewer;
}
