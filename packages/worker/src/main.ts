import { createCodexProvider } from "./codex";
import { serve } from "./service";

try {
  await serve(
    [createCodexProvider()],
    [{ name: "mock", async cleanup() {} }],
  );
} catch {
  console.error("WORKER_START_FAILED");
  process.exitCode = 1;
}
