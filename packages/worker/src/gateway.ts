import { request, type IncomingMessage } from "node:http";
import { createInterface } from "node:readline";
import { cleanupResult, turnResult, type AgentProvider, type CleanupError } from "@hunter/renderer";

export function createGatewayProvider(base = process.env.CODEX_GATEWAY_URL): AgentProvider {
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
    async open(id) {
      let lines: AsyncIterator<string> | undefined;
      let response: IncomingMessage | undefined;
      let received = false;
      let deletion: Promise<void | CleanupError> | undefined;
      function cancel() {
        response?.destroy();
        return deletion ??= cleanup(id);
      }
      return {
        async runTurn(_, renderPrompt, rawDocument, deadline) {
          try {
            response = await send("POST", "/v1/renders", deadline.signal, JSON.stringify({
              attemptId: id, rawDocument, renderPrompt,
              remainingTimeoutMs: Math.max(1, Math.floor(deadline.at - performance.now())),
            }));
            if (response.statusCode === 400) return { code: "PROVIDER_REJECTED", stage: "open" };
            if (response.statusCode !== 200) throw Error();
            lines = createInterface({ input: response })[Symbol.asyncIterator]();
            const result = turnResult.parse(JSON.parse((await lines.next()).value));
            received = true;
            if ("code" in result && result.code === "PROVIDER_UNAVAILABLE") nextCheck = 0;
            return result;
          } catch {
            nextCheck = 0;
            lines = undefined;
            return { code: "PROVIDER_UNAVAILABLE" };
          }
        },
        async cancel() {
          // A terminal result (including a remote timeout) already starts cleanup.
          if (!received) return cancel();
        },
        async close() {
          if (deletion || !lines) return cancel();
          const timer = setTimeout(() => response?.destroy(), 3000);
          try {
            return cleanupResult.parse(JSON.parse((await lines.next()).value)).cleanupError;
          } catch {
            nextCheck = 0;
            return cancel();
          } finally {
            clearTimeout(timer);
            response?.destroy();
          }
        },
      };
    },
  };
}
