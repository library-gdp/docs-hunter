import { request, type IncomingMessage } from "node:http";
import { cleanupResult, type Dispatcher, type CleanupError } from "@hunter/renderer";

export function createGatewayProvider(base = process.env.CODEX_GATEWAY_URL): Dispatcher {
  if (!base || new URL(base).protocol !== "http:") throw Error("CODEX_GATEWAY_URL required");
  // A fresh socket resolves the Compose service name again after replacement.
  function send(method: string, path: string, signal: AbortSignal, body?: string) {
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(new URL(path, base), {
        method, signal, agent: false, headers: { "Content-Type": "application/json" },
      }, resolve);
      req.on("error", reject);
      req.end(body);
    });
  }

  async function cleanup(id: string): Promise<void | CleanupError> {
    const signal = AbortSignal.timeout(3000);
    try {
      const res = await send("DELETE", "/v1/renders/" + encodeURIComponent(id), signal);
      let body = "";
      for await (const chunk of res) body += chunk;
      if (res.statusCode !== 200) return "CLEANUP_FAILED";
      return cleanupResult.parse(JSON.parse(body)).cleanupError;
    } catch {
      return signal.aborted ? "CLEANUP_TIMEOUT" : "CLEANUP_FAILED";
    }
  }

  let nextCheck = 0;
  let healthy = false;
  return {
    name: "codex",
    cleanup,
    async ready() {
      const capacity = await send("GET", "/capacity", AbortSignal.timeout(3000));
      capacity.resume();
      if (capacity.statusCode !== 200) return false;
      if (performance.now() < nextCheck) return healthy;
      try {
        const res = await send("GET", "/readyz", AbortSignal.timeout(6000));
        res.resume();
        healthy = res.statusCode === 200;
      } catch {
        healthy = false;
      }
      nextCheck = performance.now() + (healthy ? 5000 : 2000);
      return healthy;
    },
    async dispatch(batch) {
      const res = await send("POST", "/v1/renders", AbortSignal.timeout(10000), JSON.stringify(batch));
      res.resume();
      if (res.statusCode !== 202) {
        nextCheck = 0;
        if (res.statusCode === 503) return "busy";
        throw Error("Dispatch failed");
      }
    },
  };
}
