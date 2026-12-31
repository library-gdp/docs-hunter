import { log, startLogHeartbeat } from "@hunter/data/log";
import { createGatewayProvider } from "./gateway";
import { serve } from "./service";

try {
  startLogHeartbeat();
  await serve(
    [createGatewayProvider()],
    [{ name: "mock", async cleanup() {} }],
  );
} catch {
  log("worker.start_failed");
  process.exitCode = 1;
}
