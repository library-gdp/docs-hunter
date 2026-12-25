// Keep a native turn alive until the test kills this Node process.
import { createRenderer } from "@hunter/renderer";
import { loopback } from "./loopback";

const [id, jobId, port, codexHome] = process.argv.slice(2);
await createRenderer(loopback(Number(port), codexHome), 30000).render(
  { id, jobId, number: 1, provider: "codex" },
  { format: "text", content: "crash test" },
);
