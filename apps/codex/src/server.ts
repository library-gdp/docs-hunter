import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  attemptId, boundedCleanup, createRenderer, renderRequest, transportLimit,
  type AgentProvider, type CleanupError,
} from "@hunter/renderer";

async function readInput(req: IncomingMessage) {
  if (req.headers["content-type"] !== "application/json") return;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > transportLimit) return;
    chunks.push(chunk);
  }
  try {
    return renderRequest.safeParse(JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)),
    )).data;
  } catch {
    return;
  }
}

export function gateway(provider: AgentProvider, ready: () => Promise<boolean>) {
  const seen = new Map<string, number>();
  let active: { id: string; stop: AbortController; done: Promise<void | CleanupError> } | undefined;
  const remember = (id: string) => seen.set(id, Date.now() + 300_000);

  async function handle(req: IncomingMessage, res: ServerResponse) {
    for (const [id, expiry] of seen) if (expiry <= Date.now()) seen.delete(id);
    if (req.method === "GET" && req.url === "/healthz") return res.end();
    if (req.method === "GET" && req.url === "/readyz")
      return res.writeHead(await ready() ? 200 : 503).end();

    const match = req.url?.match(/^\/v1\/renders\/([^/]+)$/);
    if (req.method === "DELETE" && match && attemptId.safeParse(match[1]).success) {
      const id = match[1];
      remember(id);
      let cleanupError;
      if (active?.id === id) {
        active.stop.abort();
        cleanupError = await active.done;
      } else {
        cleanupError = await boundedCleanup(() => provider.cleanup(id));
      }
      return res.end(JSON.stringify({ cleanupError }));
    }
    if (req.method !== "POST" || req.url !== "/v1/renders") return res.writeHead(404).end();
    const input = await readInput(req);
    if (!input) return res.writeHead(400, { connection: "close" }).end();
    if (res.destroyed) return;
    const { attemptId: id, rawDocument, renderPrompt, remainingTimeoutMs } = input;
    if (seen.has(id) || active?.id === id) return res.writeHead(409).end();
    remember(id);
    if (active) return res.writeHead(503).end();

    const stop = new AbortController();
    res.once("close", () => stop.abort());
    const renderer = createRenderer(provider, Math.min(3_600_000, remainingTimeoutMs), undefined, result => {
      if (!res.destroyed) {
        res.setHeader("Content-Type", "application/x-ndjson");
        res.write(JSON.stringify(result) + "\n");
      }
    });
    // Register before starting open(), including the interval before its first await.
    const done = Promise.resolve().then(async () => {
      const result = await renderer.render(
        { id, jobId: id, number: 1, provider: provider.name },
        { ...rawDocument, renderPrompt }, stop.signal,
      );
      return result.cleanupError;
    });
    active = { id, stop, done };
    try {
      const cleanupError = await done;
      res.end(JSON.stringify({ cleanupError }) + "\n");
    } finally {
      active = undefined;
      remember(id);
    }
  }

  const server = createServer({ requestTimeout: 30_000 }, (req, res) => {
    handle(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else res.writeHead(503).end();
    });
  });
  return { server, shutdown() {
    server.close();
    active?.stop.abort();
  } };
}
