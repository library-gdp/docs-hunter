import type { Pool } from "pg";
import { reference, writeDocument, type Location } from "@hunter/data/files";
import type { RenderResult } from "./index";
import { validateHtml } from "./html";

export type ActiveDocument = Location & {
  job_id: string;
  attempt: number;
  deploy_interruptions: number;
  format: "text" | "markdown";
  render_prompt: string | null;
  remaining: number;
};

export const currentAttempt = `
  SELECT j.id job_id,j.attempt,j.deploy_interruptions,v.id version_id,d.project_id,d.kind,v.directory_path,
    v.format,v.render_prompt,
    EXTRACT(EPOCH FROM j.lease_until-clock_timestamp())::float8*1000 AS remaining
  FROM render_attempts a JOIN jobs j ON j.id=a.job_id AND j.attempt=a.number
  JOIN versions v ON v.id=j.version_id JOIN documents d ON d.id=v.document_id
  WHERE a.id=$1 AND j.status='rendering' AND j.lease_until>clock_timestamp()`;

// A duplicate tool call cannot replace a committed file. An expired attempt
// writes to a different filename and cannot change the visible version.
export async function publish(db: Pool, id: string, result: RenderResult, maxAttempts: number) {
  if ("code" in result && result.code === "CANCELLED") return false;
  const html = "html" in result ? validateHtml(result.html) : null;
  const code = "code" in result ? result.code : html ? null : "UNSAFE_HTML";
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
      UPDATE jobs SET status=$2, lease_until=NULL, error_code=$3,
        available_at=clock_timestamp()+interval '2 seconds'
      WHERE id=$1 AND lease_until>clock_timestamp()`,
      [row.job_id, status, status === "failed" ? code : null]);
    await client.query("COMMIT");
    return changed.rowCount === 1;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
