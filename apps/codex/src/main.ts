import { access, constants, mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Codex } from "@openai/codex-sdk";
import { Pool } from "pg";
import { boundedCleanup, currentAttempt, publish, type ActiveDocument } from "@hunter/renderer";
import { documentRoot, reference } from "@hunter/data/files";
import { cleanupCodex, startThread, serverCodex } from "./codex";
import { gateway } from "./server";

if (!process.getuid?.() || !process.getgid?.() || !process.env.CODEX_HOME)
  throw Error("Dedicated non-root Codex account required");

const db = new Pool({ connectionString: process.env.DATABASE_URL, allowExitOnIdle: true,
  connectionTimeoutMillis: 3000, statement_timeout: 5000 });
db.on("error", () => console.error("DATABASE_UNAVAILABLE"));

const { server, shutdown } = gateway({
  async cleanup(id) {
    const code = await boundedCleanup(() => cleanupCodex(id));
    if (code) {
      await db.query("UPDATE render_attempts SET cleanup_code=$2,cleanup_at=now() WHERE id=$1", [id, code]);
    }
    return code;
  },
  async ready() {
    if (!process.env.DATABASE_URL) return false;
    const { codexHome } = await serverCodex();
    await access(codexHome, constants.R_OK | constants.W_OK);
    await access(documentRoot(), constants.R_OK | constants.X_OK);
    await db.query("SELECT 1");
    await rmdir(await mkdtemp(join(tmpdir(), "probe-")));
    return true;
  },
  async run(batch, signal) {
    let project: string | undefined;
    let deadline = performance.now() + batch.timeoutMs;
    for (const { id, rawRef } of batch.documents) {
      const start = performance.now();
      const { rows: [row] } = await db.query<ActiveDocument>(currentAttempt + " AND a.provider='codex'", [id]);
      if (!row || reference(row) !== rawRef || (project && project !== row.project_id)) return;
      project = row.project_id;
      deadline = Math.min(deadline, start + row.remaining);
    }
    try {
      const runtime = await serverCodex();
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0 || signal.aborted) return;
      const thread = startThread(runtime, options => new Codex(options), batch.documents[0].id, batch);
      await thread.run(JSON.stringify({ indices: batch.documents.map((_, i) => i) }), {
        signal: AbortSignal.any([signal, AbortSignal.timeout(remaining)]),
      });
    } finally {
      // MCP has already committed completed documents. Only unfinished jobs match.
      // Shutdown leaves interrupted work for deployment recovery without a retry charge.
      for (const { id } of batch.documents) {
        if (signal.aborted) break;
        await publish(db, id, { code: "PROVIDER_UNAVAILABLE", stage: "runTurn" }, batch.maxAttempts);
      }
    }
  },
});
server.listen(8080, process.env.CODEX_BIND ?? "127.0.0.1");
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
