// Shared by the offline HTML module and the web app outside the script-free frame.
/**
 * @param {Document} doc
 * @param {typeof import("svg-pan-zoom")} panZoom
 */
export function mountDiagrams(doc, panZoom) {
  const controller = new AbortController();
  const { signal } = controller;
  for (const panel of doc.querySelectorAll(".diagram")) {
    const controls = panel.querySelector(".diagram-controls");
    const hint = panel.querySelector(".diagram-hint");
    const percent = controls?.querySelector("output");
    if (!controls || !hint || !percent) continue;
    const [minus, plus, fit] = controls.querySelectorAll("button");
    const layouts = Array.from(panel.querySelectorAll("svg"));
    /** @type {Map<SVGSVGElement, ReturnType<typeof panZoom>>} */
    const instances = new Map();
    /** @type {ReturnType<typeof panZoom>} */
    let viewer;

    // Wait for a visible layout, including when opening details or rotating a phone.
    const observer = new ResizeObserver(() => {
      const svg = layouts.find(item => item.clientWidth && item.clientHeight);
      if (!svg) return;
      const existing = instances.get(svg);
      if (existing) {
        viewer = existing.resize().reset();
      } else {
        const viewBox = svg.getAttribute("viewBox");
        if (!viewBox) return;
        viewer = panZoom(svg, {
          minZoom: 0.4, maxZoom: 12, zoomScaleSensitivity: 0.25,
          onZoom: scale => { percent.textContent = Math.round(scale * 100) + "%"; },
        });
        instances.set(svg, viewer);
        svg.setAttribute("tabindex", "0");
        signal.addEventListener("abort", () => {
          instances.get(svg)?.destroy();
          svg.setAttribute("viewBox", viewBox);
          svg.querySelector(".svg-pan-zoom_viewport")?.removeAttribute("transform");
        });
      }
      percent.textContent = "100%";
      controls.removeAttribute("hidden");
      hint.removeAttribute("hidden");
    });

    for (const svg of layouts) {
      observer.observe(svg);
      svg.addEventListener("wheel", event => {
        // Leave ordinary scrolling to the surrounding document.
        if (!event.ctrlKey && !event.metaKey) event.stopImmediatePropagation();
      }, { capture: true, signal });
      svg.addEventListener("keydown", event => {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        switch (event.key) {
          case "+": case "=": viewer.zoomIn(); break;
          case "-": viewer.zoomOut(); break;
          case "0": viewer.reset(); break;
          case "ArrowLeft": viewer.panBy({ x: -32, y: 0 }); break;
          case "ArrowRight": viewer.panBy({ x: 32, y: 0 }); break;
          case "ArrowUp": viewer.panBy({ x: 0, y: -32 }); break;
          case "ArrowDown": viewer.panBy({ x: 0, y: 32 }); break;
          default: return;
        }
        event.preventDefault();
      }, { signal });
    }
    signal.addEventListener("abort", () => observer.disconnect());
    minus.addEventListener("click", () => viewer.zoomOut(), { signal });
    plus.addEventListener("click", () => viewer.zoomIn(), { signal });
    fit.addEventListener("click", () => viewer.reset(), { signal });
  }
  return () => controller.abort();
}
