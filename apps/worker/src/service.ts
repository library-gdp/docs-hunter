import { log } from "@hunter/data/log";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { Pool } from "pg";
import { parse } from "yaml";
import { z } from "zod";
import { createRenderer, hourMs, type AgentProvider, type Dispatcher } from "./agent";
import { processOne, Queue } from "./queue";

export function configure(
  yaml: string,
  providers: ReadonlyMap<string, AgentProvider | Dispatcher>,
) {
  const { provider, timeout_seconds, max_attempts } = z
    .object({
      renderer: z.object({
        provider: z.string(),
        timeout_seconds: z.number().positive().min(0.001).max(2147483),
        max_attempts: z.int32().positive(),
      }),
    })
    .parse(parse(yaml)).renderer;
  const adapter = providers.get(provider);
  if (!adapter) throw new Error("Unregistered renderer");
  return {
    timeoutMs: Math.min(hourMs, Math.ceil(timeout_seconds * 1000)),
    provider,
    maxAttempts: max_attempts,
  };
}

export async function serve(
  adapters: (AgentProvider | Dispatcher)[],
  historical: Pick<AgentProvider, "name" | "cleanup">[] = [],
) {
  const recovery = new Map(
    [...historical, ...adapters].map((p) => [p.name, p]),
  );
  const providers = new Map(adapters.map((p) => [p.name, p]));
  const yaml = readFileSync(
    process.env.CONFIG_PATH ??
      new URL("../../../docs-hunter.yaml", import.meta.url),
    "utf8",
  );
  const { timeoutMs, provider, maxAttempts } = configure(yaml, providers);
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL required");
  const db = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
  });
  db.on("error", () => log("database.unavailable"));
  const queue = new Queue(db, maxAttempts, timeoutMs);
  const adapter = providers.get(provider)!;
  const stop = new AbortController();
  let step: () => Promise<boolean>;
  if ("dispatch" in adapter) {
    step = () => queue.dispatch(adapter);
  } else {
    const renderer = createRenderer(adapter, timeoutMs, (attempt, timings) =>
      log("render.timing", { ...attempt, ...timings }));
    step = () => processOne(queue, provider, renderer, stop.signal);
  }
  const shutdown = () => stop.abort();
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  async function loop(step: () => Promise<boolean>) {
    while (!stop.signal.aborted) {
      try {
        if (await step()) continue;
      } catch {
        // Never log database or vendor errors containing document data.
        log("worker.step_failed");
      }
      await wait(500);
    }
  }
  try {
    await Promise.all([
      loop(async () => {
        if (adapter.ready && !(await adapter.ready())) return false;
        return !stop.signal.aborted && step();
      }),
      loop(async () => {
        await queue.recover();
        await queue.reclaim(recovery);
        return false;
      }),
    ]);
  } finally {
    await db.end();
  }
}
