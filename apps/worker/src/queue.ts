import type { Pool } from "pg";
import {
  type AgentProvider,
  type Renderer,
  type Attempt,
  type Dispatcher, batchLimit, publishAndReport, hourMs,
  boundedCleanup,
} from "./agent";
import { log } from "@hunter/data/log";
import { readDocument, reference, type Location } from "@hunter/data/files";

type Claim = Attempt & Location & {
  waitMs: number;
  format: "markdown" | "text";
  renderPrompt: string | null;
};

// Only run with the worker stopped. Keep attempt numbers unique for stale-result fencing.
export async function requeueInterrupted(db: Pool) {
  const { rowCount } = await db.query(`
    WITH interrupted AS (
      UPDATE jobs SET status='queued', lease_until=NULL, available_at=now(),
        deploy_interruptions=deploy_interruptions+1
      WHERE status='rendering'
      RETURNING id,attempt
    )
    UPDATE render_attempts a SET cleanup_at=now() FROM interrupted i
    WHERE a.job_id=i.id AND a.number=i.attempt
  `);
  return rowCount;
}

export class Queue {
  constructor(
    private readonly db: Pool,
    readonly maxAttempts: number,
    readonly timeoutMs = hourMs,
  ) {}

  async claim(provider: string): Promise<Claim | undefined> {
    return (await this.claimBatch(provider, 1))[0];
  }

  async claimBatch(provider: string, limit = batchLimit) {
    // The attempt record and lease are visible together before open() can run.
    const { rows } = await this.db.query<Claim>(
      `
      WITH next AS (
        SELECT j.id FROM jobs j JOIN versions v ON v.id=j.version_id
        JOIN documents d ON d.id=v.document_id
        WHERE j.status='queued' AND j.available_at<=now()
        AND d.project_id=(
          SELECT d0.project_id FROM jobs j0 JOIN versions v0 ON v0.id=j0.version_id
          JOIN documents d0 ON d0.id=v0.document_id
          WHERE j0.status='queued' AND j0.available_at<=now()
          ORDER BY j0.available_at,j0.id LIMIT 1
        )
        ORDER BY j.available_at,j.id LIMIT $3 FOR UPDATE OF j SKIP LOCKED
      ), claimed AS (
        UPDATE jobs j SET status='rendering', attempt=attempt+1,
          lease_until=clock_timestamp()+$2*interval '1 millisecond'
        FROM next WHERE j.id=next.id RETURNING j.*
      ), attempt AS (
        INSERT INTO render_attempts(job_id,number,provider)
        SELECT id,attempt,$1 FROM claimed RETURNING *
      )
      SELECT a.id,a.job_id AS "jobId",a.number,a.provider,
        d.project_id,d.kind,v.directory_path,v.id version_id,v.format,v.render_prompt AS "renderPrompt",
        EXTRACT(EPOCH FROM clock_timestamp()-v.received_at)::float8*1000 AS "waitMs"
      FROM attempt a JOIN claimed j ON j.id=a.job_id JOIN versions v ON v.id=j.version_id
      JOIN documents d ON d.id=v.document_id
    `,
      [provider, this.timeoutMs, Math.min(limit, batchLimit)],
    );
    for (const claim of rows) log("render.claimed", claim);
    return rows;
  }

  async dispatch(adapter: Dispatcher) {
    const claims = await this.claimBatch(adapter.name);
    if (!claims.length) return false;
    // An ambiguous HTTP failure may already have started a session.
    // Leave the lease intact so a lost acknowledgement cannot duplicate it.
    let response;
    try {
      response = await adapter.dispatch({
        documents: claims.map(row => ({ id: row.id, rawRef: reference(row) })),
        maxAttempts: this.maxAttempts,
        timeoutMs: this.timeoutMs,
      });
    } catch (error) {
      for (const claim of claims) log("render.dispatch_unknown", claim);
      throw error;
    }
    if (response === "busy") {
      // Another worker may have taken the last slot after the capacity probe.
      for (const claim of claims)
        await this.finish(claim, { code: "PROVIDER_UNAVAILABLE", stage: "open", reason: "DISPATCH_BUSY" });
      return false;
    }
    for (const claim of claims) log("render.dispatched", claim);
    return true;
  }

  async finish(a: Attempt, result: Awaited<ReturnType<Renderer["render"]>>, durationMs?: number) {
    if (result.cleanupError) {
      log("render.cleanup_failed", { ...a, code: result.cleanupError });
      await this.db.query(
        `
        UPDATE render_attempts SET cleanup_code=$2,cleanup_at=now() WHERE id=$1
      `,
        [a.id, result.cleanupError],
      );
    }
    return publishAndReport(this.db, a.id, result, this.maxAttempts, durationMs);
  }

  async recover() {
    // Use a guarded update for expiry. SKIP LOCKED is reserved for claims.
    const { rows } = await this.db.query<Attempt & { status: string }>(
      `
      WITH expired AS (
        SELECT id,attempt FROM jobs WHERE status='rendering' AND lease_until<=now()
        ORDER BY lease_until LIMIT 32
      ), changed AS (
        UPDATE jobs j SET
          status=CASE WHEN j.attempt-j.deploy_interruptions<$1 THEN 'queued' ELSE 'failed' END,
          error_code=CASE WHEN j.attempt-j.deploy_interruptions>=$1 THEN 'LEASE_EXPIRED' END,
          lease_until=NULL,available_at=now()+interval '2 seconds'
        FROM expired e WHERE j.id=e.id AND j.attempt=e.attempt AND j.status='rendering'
          AND j.lease_until<=clock_timestamp()
        RETURNING j.id,j.attempt,j.status
      )
      UPDATE render_attempts a SET cleanup_at=now() FROM changed c
      WHERE a.job_id=c.id AND a.number=c.attempt
      RETURNING a.id,a.job_id AS "jobId",a.number,a.provider,c.status
    `,
      [this.maxAttempts],
    );
    for (const { status, ...attempt } of rows)
      log(status === "queued" ? "render.retry" : "render.failed", { ...attempt, code: "LEASE_EXPIRED" });
  }

  async reclaim(
    providers: ReadonlyMap<string, Pick<AgentProvider, "cleanup">>,
  ) {
    const {
      rows: [attempt],
    } = await this.db.query<Attempt>(`
      UPDATE render_attempts SET cleanup_at=now()+interval '10 seconds'
      WHERE id=(SELECT id FROM render_attempts WHERE cleanup_at<=now()
        ORDER BY cleanup_at LIMIT 1)
      AND cleanup_at<=now()
      RETURNING id,job_id AS "jobId",number,provider
    `);
    if (!attempt) return;
    const provider = providers.get(attempt.provider);
    const code = provider
      ? await boundedCleanup(() => provider.cleanup(attempt.id))
      : "CLEANUP_FAILED";
    if (code) log("render.cleanup_failed", { ...attempt, code });
    await this.db.query(
      `
      UPDATE render_attempts SET cleanup_code=coalesce($2,cleanup_code),
        cleanup_at=CASE WHEN $2::text IS NOT NULL THEN now()+interval '10 seconds' END
      WHERE id=$1
    `,
      [attempt.id, code ?? null],
    );
  }
}

export async function processOne(
  queue: Queue,
  provider: string,
  renderer: Renderer,
  signal?: AbortSignal,
) {
  const claim = await queue.claim(provider);
  if (!claim) return false;
  const { id, jobId, number, format, renderPrompt } = claim;
  const attempt = { id, jobId, number, provider };
  const version = {
    format,
    content: await readDocument(reference(claim)),
    ...(renderPrompt == null ? {} : { renderPrompt }),
  };
  log("render.started", attempt);
  const started = performance.now();
  const result = await renderer.render(attempt, version, signal);
  await queue.finish(attempt, result, performance.now() - started);
  return true;
}
