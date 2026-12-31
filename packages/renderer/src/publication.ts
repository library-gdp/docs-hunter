import type { Pool } from "pg";
import { failureReason, log } from "@hunter/data/log";
import { reference, writeDocument, type Location } from "@hunter/data/files";
import type { RenderResult } from "./index";
import { validateHtml } from "./html";

export type ActiveDocument = Location & {
  job_id: string;
  attempt: number;
  provider: string;
  deploy_interruptions: number;
  format: "text" | "markdown";
  render_prompt: string | null;
  remaining: number;
};

export const currentAttempt = `
  SELECT j.id job_id,j.attempt,a.provider,j.deploy_interruptions,v.id version_id,d.project_id,d.kind,v.directory_path,
    v.format,v.render_prompt,
    EXTRACT(EPOCH FROM j.lease_until-clock_timestamp())::float8*1000 AS remaining
  FROM render_attempts a JOIN jobs j ON j.id=a.job_id AND j.attempt=a.number
  JOIN versions v ON v.id=j.version_id JOIN documents d ON d.id=v.document_id
  WHERE a.id=$1 AND j.status='rendering' AND j.lease_until>clock_timestamp()`;

// The stdio document MCP must keep stdout reserved for JSON-RPC.
export async function publish(db: Pool, id: string, result: RenderResult, maxAttempts: number) {
  return Boolean(await commitPublication(db, id, result, maxAttempts));
}

export async function publishAndReport(
  db: Pool, id: string, result: RenderResult, maxAttempts: number, durationMs?: number,
) {
  const committed = await commitPublication(db, id, result, maxAttempts);
  if (!committed) return false;
  const { status, ...fields } = committed;
  log(status === "queued" ? "render.retry" : status === "ready" ? "render.ready" : "render.failed",
    { ...fields, durationMs });
  return true;
}

// A duplicate tool call cannot replace a committed file. An expired attempt
// writes to a different filename and cannot change the visible version.
async function commitPublication(db: Pool, id: string, result: RenderResult, maxAttempts: number) {
  if ("code" in result && result.code === "CANCELLED") return false;
  const html = "html" in result ? validateHtml(result.html) : null;
  const code = "code" in result ? result.code : html ? null : "UNSAFE_HTML";
  const reason = "code" in result && result.code === "PROVIDER_UNAVAILABLE"
    ? failureReason(result.reason) : undefined;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows: [row] } = await client.query<ActiveDocument>(currentAttempt + " FOR UPDATE OF j", [id]);
    if (!row) {
      await client.query("ROLLBACK");
      return false;
    }
    if (html) await writeDocument(reference(row, row.attempt), html);
    const retry = (code === "RENDER_TIMEOUT" || code === "PROVIDER_UNAVAILABLE")
      && row.attempt - row.deploy_interruptions < maxAttempts;
    const status = html ? "ready" : retry ? "queued" : "failed";
    const changed = await client.query(`
      UPDATE jobs SET status=$2, lease_until=NULL, error_code=$3, failure_reason=$4,
        available_at=clock_timestamp()+interval '2 seconds'
      WHERE id=$1 AND lease_until>clock_timestamp()`,
      [row.job_id, status, status === "failed" ? code : null, status === "failed" ? reason : null]);
    await client.query("COMMIT");
    return changed.rowCount === 1 && {
      jobId: row.job_id, number: row.attempt, provider: row.provider, status, code, reason,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
