import { cleanupCodex } from "../src/codex";
import { serve } from "../src/service";

await serve(
  [
    {
      name: "mock",
      async cleanup() {},
      async open() {
        return {
          async runTurn(_instructions, _prompt, { content }, { signal }) {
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
  [{ name: "codex", cleanup: cleanupCodex }],
);
