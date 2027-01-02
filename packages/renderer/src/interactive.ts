import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { renderDiagram } from "./diagram";
import { interactiveStyles } from "./styles";

type Element = DefaultTreeAdapterTypes.Element;
type Child = DefaultTreeAdapterTypes.ChildNode;

function reject(): never {
  throw new Error("UNSAFE_HTML");
}

const identifier = /^[a-z][a-z0-9_-]{0,63}$/;
const label = (s: string) => s.length <= 512 && !!s.trim();

// The tokenizer checks even markup discarded during HTML error recovery.
export function checkAttributes(tag: string, attrs: Element["attrs"]) {
  for (const { name, value } of attrs) {
    switch (tag) {
      case "button":
        if (name === "type" && value === "button") continue;
        if (name === "command" && (value === "show-modal" || value === "close")) continue;
        if ((name === "commandfor" || name === "popovertarget") && identifier.test(value)) continue;
        break;
      case "dialog":
        if (name === "id" && identifier.test(value)) continue;
        if (name === "aria-label" && label(value)) continue;
        break;
      case "div":
        if (name === "class" && (value === "tabs" || value === "diagram")) continue;
        if (name === "id" && identifier.test(value)) continue;
        if (name === "popover" && (value === "" || value === "auto")) continue;
        break;
      case "details":
        if (name === "open" && (value === "" || value === "open")) continue;
        if (name === "name" && identifier.test(value)) continue;
        break;
      case "span":
        if (name === "data-note" && label(value)) continue;
        if (name === "class" && ["keyword", "string", "comment", "number"].includes(value)) continue;
        break;
    }
    reject();
  }
}

function attr(element: Element, name: string) {
  return element.attrs.find(a => a.name === name)?.value;
}

// Validate references on the parsed tree, before adding renderer-owned attributes.
export function prepareInteractions(nodes: Child[]) {
  const targets = new Set<string>();
  const dialogs = new Set<string>();
  const popovers = new Set<string>();
  const opened = new Set<string>();
  const closed = new Set<string>();
  const toggled = new Set<string>();
  let styled = false;
  let diagrams = 0;

  function visit(node: Child, modal?: string) {
    if (!("tagName" in node)) return;
    const tag = node.tagName;
    const id = attr(node, "id");
    if (id) {
      if (targets.has(id)) reject();
      targets.add(id);
    }
    if (tag === "div" && attr(node, "class") === "diagram") {
      const [data] = node.childNodes;
      if (node.attrs.length !== 1 || node.childNodes.length !== 1 || !("value" in data)) reject();
      if (++diagrams > 8) reject();
      // Only the generated SVG and controls may bypass the model's tag allowlist.
      node.childNodes = parseFragment(renderDiagram(data.value, diagrams)).childNodes;
      return;
    }
    if (node.attrs.length || ["dialog", "button", "details", "summary"].includes(tag)) styled = true;

    if (tag === "dialog") {
      if (!id || modal) reject();
      modal = id;
      dialogs.add(id);
      node.attrs.push({ name: "style", value: "position-anchor:--dh-" + id });
    } else if (tag === "div" && attr(node, "class") === "tabs") {
      if (node.attrs.length !== 1) reject();
      const panels = node.childNodes.filter((c): c is Element => "tagName" in c);
      if (!panels.length) reject();
      const group = attr(panels[0], "name");
      if (!group || panels.some(p => p.tagName !== "details" || attr(p, "name") !== group)) reject();
    } else if (tag === "div" && node.attrs.length) {
      if (!id || attr(node, "popover") == null) reject();
      popovers.add(id);
    } else if (tag === "button") {
      const command = attr(node, "command");
      const target = attr(node, "commandfor");
      const popover = attr(node, "popovertarget");
      if (popover && !command && !target) {
        toggled.add(popover);
      } else if (!popover && target && command === "show-modal") {
        // A single anchor per dialog keeps it near its trigger in tall frames.
        if (modal || opened.has(target)) reject();
        opened.add(target);
        node.attrs.push({ name: "style", value: "anchor-name:--dh-" + target });
      } else if (!popover && target && command === "close" && target === modal) {
        closed.add(target);
      } else reject();
    } else if (tag === "details") {
      const children = node.childNodes.filter(c => "tagName" in c);
      if (children[0]?.nodeName !== "summary" || children.slice(1).some(c => c.nodeName === "summary")) reject();
    } else if (tag === "summary" && node.parentNode?.nodeName !== "details") {
      reject();
    } else if (tag === "span") {
      const note = attr(node, "data-note");
      if (note) {
        const code = node.parentNode;
        if (code?.nodeName !== "code" || code.parentNode?.nodeName !== "pre") reject();
        node.attrs.push({ name: "tabindex", value: "0" }, { name: "aria-description", value: note });
      }
    }
    for (const child of node.childNodes) visit(child, modal);
  }

  for (const node of nodes) visit(node);
  if (opened.size !== dialogs.size || toggled.size !== popovers.size) reject();
  for (const id of dialogs) if (!opened.has(id) || !closed.has(id)) reject();
  for (const id of popovers) if (!toggled.has(id)) reject();
  return { styles: styled ? interactiveStyles : "", diagrams };
}
