import { createGatewayProvider } from "./gateway";
import { serve } from "./service";

try {
  await serve(
    [createGatewayProvider()],
    [{ name: "mock", async cleanup() {} }],
  );
} catch {
  console.error("WORKER_START_FAILED");
  process.exitCode = 1;
}
