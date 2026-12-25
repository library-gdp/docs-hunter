// Disposable worker for the native crash test. Keep the SDK's subprocess alive
// in a pending turn until the test kills this Node process.
import { Codex } from "@openai/codex-sdk";
import { createCodexProvider, createRenderer } from "../src/index";

const [id, jobId, port] = process.argv.slice(2);
const provider = createCodexProvider(
  "hunter-fake-key",
  (options) =>
    new Codex({ ...options, baseUrl: `http://127.0.0.1:${Number(port)}/v1` }),
);
await createRenderer(provider, 30000).render(
  { id, jobId, number: 1, provider: "codex" },
  { format: "text", content: "crash test" },
);
