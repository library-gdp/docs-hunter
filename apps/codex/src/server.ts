import { log } from "@hunter/data/log";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { boundedCleanup, renderRequest, type Batch, type CleanupError } from "@hunter/renderer";
import { z } from "zod";

async function readInput(req: IncomingMessage) {
  if (req.headers["content-type"] !== "application/json") return;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 160 * 1024) return;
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

export interface Sessions {
  ready(): Promise<boolean>;
  run(batch: Batch, signal: AbortSignal): Promise<void>;
  cleanup(id: string): Promise<void | CleanupError>;
}

export function gateway(sessions: Sessions) {
  const seen = new Map<string, number>();
  const active = new Map<string, { stop: AbortController; done: Promise<void | CleanupError> }>();
  const remember = (id: string) => seen.set(id, Date.now() + 300_000);
  const full = () => new Set(active.values()).size >= 8;

  async function handle(req: IncomingMessage, res: ServerResponse) {
    for (const [id, expiry] of seen) if (expiry <= Date.now()) seen.delete(id);
    if (req.method === "GET" && req.url === "/healthz") return res.end();
    if (req.method === "GET" && req.url === "/readyz")
      return res.writeHead(await sessions.ready() ? 200 : 503).end();
    if (req.method === "GET" && req.url === "/capacity")
      return res.writeHead(full() ? 503 : 200).end();

    const match = req.url?.match(/^\/v1\/renders\/([^/]+)$/);
    if (req.method === "DELETE" && match && z.uuid().safeParse(match[1]).success) {
      const id = match[1];
      remember(id);
      const running = active.get(id);
      running?.stop.abort();
      const cleanupError = await (running?.done ?? boundedCleanup(() => sessions.cleanup(id)));
      return res.end(JSON.stringify({ cleanupError }));
    }
    if (req.method !== "POST" || req.url !== "/v1/renders") return res.writeHead(404).end();
    const batch = await readInput(req);
    if (!batch) return res.writeHead(400, { connection: "close" }).end();
    if (batch.documents.some(({ id }) => seen.has(id) || active.has(id)))
      return res.writeHead(409).end();
    if (full()) return res.writeHead(503).end();

    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), batch.timeoutMs);
    const done = Promise.resolve().then(async () => {
      try {
        await sessions.run(batch, stop.signal);
      } catch {
        log("render.session_failed");
      } finally {
        clearTimeout(timer);
      }
      const cleanup = await boundedCleanup(() => sessions.cleanup(batch.documents[0].id));
      for (const { id } of batch.documents) {
        active.delete(id);
        remember(id);
      }
      if (cleanup) log("render.cleanup_failed", { code: cleanup });
      return cleanup;
    });
    const session = { stop, done };
    for (const { id } of batch.documents) active.set(id, session);
    res.writeHead(202).end();
  }

  const server = createServer({ requestTimeout: 30_000 }, (req, res) => {
    handle(req, res).catch(() => res.writeHead(503).end());
  });
  return { server, shutdown() {
    server.close();
    for (const session of active.values()) session.stop.abort();
  } };
}
