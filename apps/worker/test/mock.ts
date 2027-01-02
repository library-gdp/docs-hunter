import { serve } from "../src/service";

await serve(
  [
    {
      name: "mock",
      async cleanup() {},
      async open() {
        return {
          async runTurn(_instructions, _prompt, { content }, { signal }) {
            if (content === "DIAGRAM_HTML")
              return {
                html: `<div class="diagram">{"title":"게시 과정","nodes":[["a","접수"],["b","검증"],["c","게시"]],
                  "edges":[["a","b"],["b","c","통과"]]}</div>
                  <details><summary>실패 경로</summary><div class="diagram">{"title":"오류 처리",
                  "nodes":[["a","검증"],["b","실패"]],"edges":[["a","b","거부"]]}</div></details>`,
              };
            if (content === "INTERACTIVE_HTML")
              return {
                html: `<button commandfor="build" command="show-modal">build.sh</button>
<dialog id="build" aria-label="build.sh">
  <button commandfor="build" command="close">닫기</button>
  <pre><code><span data-note="셸 선택">#!/bin/sh</span>
<span data-note="오류 발생 시 중단">set -e</span>
<span data-note="태그 출력">  echo '&lt;script&gt;'</span>
</code></pre></dialog>
<button popovertarget="info">설명</button><div id="info" popover>빌드 정보</div>
<div class="tabs"><details name="steps" open><summary>빌드</summary><p>빌드 단계</p></details>
<details name="steps"><summary>검증</summary><p>검증 단계</p></details></div>` + "<p>본문</p>".repeat(100),
              };
            if (content === "UNSAFE_HTML")
              return { html: '<p onclick="alert()">unsafe</p>' };
            if (content === "PROVIDER_REJECTED")
              return { code: "PROVIDER_REJECTED" };
            if (content === "RENDER_TIMEOUT") {
              await new Promise<void>((resolve) =>
                signal.addEventListener("abort", () => resolve(), {
                  once: true,
                }),
              );
              return { code: "CANCELLED" };
            }
            return {
              html:
                "<pre>" +
                content
                  .replaceAll("&", "&amp;")
                  .replaceAll("<", "&lt;")
                  .replaceAll(">", "&gt;") +
                "</pre>",
            };
          },
          async cancel() {},
          async close() {},
        };
      },
    },
  ],
);
