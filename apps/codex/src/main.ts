import { log, startLogHeartbeat, type FailureReason } from "@hunter/data/log";
import { access, constants, mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { boundedCleanup, currentAttempt, type ActiveDocument } from "@hunter/renderer";
import { documentRoot, reference } from "@hunter/data/files";
import { cleanupCodex, runBatch, serverCodex } from "./codex";
import { sessionFailure } from "./diagnostics";
import { finishBatch } from "./results";
import { gateway } from "./server";

if (!process.getuid?.() || !process.getgid?.() || !process.env.CODEX_HOME)
  throw Error("Dedicated non-root Codex account required");

const db = new Pool({ connectionString: process.env.DATABASE_URL, allowExitOnIdle: true,
  connectionTimeoutMillis: 3000, statement_timeout: 5000 });
db.on("error", () => log("database.unavailable"));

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
    const attempts = [];
    let project: string | undefined;
    let deadline = performance.now() + batch.timeoutMs;
    for (const { id, rawRef } of batch.documents) {
      const start = performance.now();
      const { rows: [row] } = await db.query<ActiveDocument>(currentAttempt + " AND a.provider='codex'", [id]);
      if (!row || reference(row) !== rawRef || (project && project !== row.project_id)) return;
      attempts.push({ jobId: row.job_id, number: row.attempt, provider: row.provider });
      project = row.project_id;
      deadline = Math.min(deadline, start + row.remaining);
    }
    const started = performance.now();
    for (const attempt of attempts) log("render.started", attempt);
    let reasons: FailureReason[] = [];
    let timeout: AbortSignal | undefined;
    try {
      const runtime = await serverCodex();
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0 || signal.aborted) {
        reasons = attempts.map(() => "DEADLINE");
        return;
      }
      timeout = AbortSignal.timeout(remaining);
      reasons = await runBatch(runtime, batch, AbortSignal.any([signal, timeout]));
    } catch (error) {
      if (signal.aborted) return;
      const reason = timeout?.aborted ? "DEADLINE" : sessionFailure(error);
      reasons = attempts.map(() => reason);
      for (const attempt of attempts) log("render.session_failed", { ...attempt, reason });
    } finally {
      await finishBatch(db, batch, signal, performance.now() - started, reasons);
    }
  },
});
server.listen(8080, process.env.CODEX_BIND ?? "127.0.0.1");
startLogHeartbeat();
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
