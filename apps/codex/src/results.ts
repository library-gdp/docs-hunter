import type { Pool } from "pg";
import { log, type FailureReason } from "@hunter/data/log";
import { publishAndReport, type Batch } from "@hunter/renderer";

export async function finishBatch(
  db: Pool, batch: Batch, signal: AbortSignal, durationMs: number, reasons: readonly FailureReason[] = [],
) {
  // The stdio MCP commits documents independently. Only unfinished attempts
  // can change here. Shutdown leaves them for deployment recovery.
  const completed: string[] = [];
  for (const [index, { id }] of batch.documents.entries()) {
    if (!signal.aborted && await publishAndReport(db, id,
      { code: "PROVIDER_UNAVAILABLE", stage: "runTurn", reason: reasons[index] ?? "NOT_PUBLISHED" },
      batch.maxAttempts, durationMs)) continue;
    completed.push(id);
  }
  if (!completed.length) return;
  // Observe MCP outcomes from the gateway, never its JSON-RPC streams.
  // A late session must not report another attempt's result or a worker expiry.
  try {
    const { rows } = await db.query(`
      SELECT j.id AS "jobId",a.number,a.provider,j.status,j.error_code AS code
      FROM render_attempts a JOIN jobs j ON j.id=a.job_id AND j.attempt=a.number
      WHERE a.id=ANY($1::uuid[]) AND a.provider='codex'
        AND (j.status='ready' OR (j.status='failed' AND j.error_code IN ('UNSAFE_HTML','INVALID_OUTPUT')))
    `, [completed]);
    for (const { status, ...fields } of rows)
      log(status === "ready" ? "render.ready" : "render.failed", { ...fields, durationMs });
  } catch {
    log("render.observation_failed");
  }
}
