import type { Pool } from "pg";
import {
  type AgentProvider,
  type Renderer,
  type Attempt,
  type RenderVersion,
  boundedCleanup,
} from "./agent";
import { validateHtml } from "./html";

type Claim = Attempt & RenderVersion & { waitMs: number };
const leaseMs = 30000;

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
    private readonly maxAttempts: number,
  ) {}

  async claim(provider: string): Promise<Claim | undefined> {
    // The attempt record and lease are visible together before open() can run.
    const { rows } = await this.db.query<Claim>(
      `
      WITH next AS (
        SELECT id FROM jobs WHERE status='queued' AND available_at<=now()
        ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE jobs j SET status='rendering', attempt=attempt+1,
          lease_until=clock_timestamp()+$2*interval '1 millisecond'
        FROM next WHERE j.id=next.id RETURNING j.*
      ), attempt AS (
        INSERT INTO render_attempts(job_id,number,provider)
        SELECT id,attempt,$1 FROM claimed RETURNING *
      )
      SELECT a.id,a.job_id AS "jobId",a.number,a.provider,
        v.format,v.content,v.render_prompt AS "renderPrompt",
        EXTRACT(EPOCH FROM clock_timestamp()-v.received_at)::float8*1000 AS "waitMs"
      FROM attempt a JOIN claimed j ON j.id=a.job_id JOIN versions v ON v.id=j.version_id
    `,
      [provider, leaseMs],
    );
    return rows[0];
  }

  async renew(a: Attempt) {
    const result = await this.db.query(
      `
      UPDATE jobs SET lease_until=clock_timestamp()+$3*interval '1 millisecond'
      WHERE id=$1 AND attempt=$2 AND status='rendering' AND lease_until>clock_timestamp()
    `,
      [a.jobId, a.number, leaseMs],
    );
    return result.rowCount === 1;
  }

  async finish(a: Attempt, result: Awaited<ReturnType<Renderer["render"]>>) {
    if (result.cleanupError) {
      await this.db.query(
        `
        UPDATE render_attempts SET cleanup_code=$2,cleanup_at=now() WHERE id=$1
      `,
        [a.id, result.cleanupError],
      );
    }
    if ("code" in result && result.code === "CANCELLED") return false;
    const html = "html" in result ? validateHtml(result.html) : null;
    const code = "code" in result ? result.code : html ? null : "UNSAFE_HTML";
    const retryable = code === "RENDER_TIMEOUT" || code === "PROVIDER_UNAVAILABLE";
    const { rowCount } = await this.db.query(
      `
      WITH changed AS (
        UPDATE jobs SET status=CASE
            WHEN $5::text IS NOT NULL THEN 'ready'
            WHEN $3 AND attempt-deploy_interruptions<$6 THEN 'queued'
            ELSE 'failed' END,
          lease_until=NULL,
          error_code=CASE WHEN $3 AND attempt-deploy_interruptions<$6 THEN NULL ELSE $4 END,
          available_at=clock_timestamp()+interval '2 seconds'
        WHERE id=$1 AND attempt=$2 AND status='rendering' AND lease_until>clock_timestamp()
        RETURNING version_id
      ), published AS (
        UPDATE versions SET html=$5 FROM changed
        WHERE versions.id=changed.version_id AND $5::text IS NOT NULL
      ) SELECT version_id FROM changed
    `,
      [a.jobId, a.number, retryable, code, html, this.maxAttempts],
    );
    if (rowCount) report(a, { code });
    return rowCount === 1;
  }

  async recover() {
    // Use a guarded update for expiry. SKIP LOCKED is reserved for claims.
    const { rows } = await this.db.query<Attempt>(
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
        RETURNING j.id,j.attempt
      )
      UPDATE render_attempts a SET cleanup_at=now() FROM changed c
      WHERE a.job_id=c.id AND a.number=c.attempt
      RETURNING a.id,a.job_id AS "jobId",a.number,a.provider
    `,
      [this.maxAttempts],
    );
    for (const attempt of rows) report(attempt, { code: "LEASE_EXPIRED" });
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
    if (code) report(attempt, { code });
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

export function report(
  { jobId, provider, number }: Attempt,
  metrics: Record<string, string | number | null>,
) {
  console.info(JSON.stringify({ jobId, provider, number, ...metrics }));
}

export async function processOne(
  queue: Queue,
  provider: string,
  renderer: Renderer,
  signal?: AbortSignal,
) {
  const claim = await queue.claim(provider);
  if (!claim) return false;
  const { id, jobId, number, format, content, renderPrompt, waitMs } = claim;
  const attempt = { id, jobId, number, provider };
  const version = {
    format,
    content,
    ...(renderPrompt == null ? {} : { renderPrompt }),
  };
  const lost = new AbortController();
  const stop = signal ? AbortSignal.any([lost.signal, signal]) : lost.signal;
  const heartbeat = setInterval(async () => {
    try {
      if (!(await queue.renew(attempt))) lost.abort();
    } catch {
      lost.abort();
    }
  }, leaseMs / 3);
  const started = performance.now();
  try {
    const result = await renderer.render(attempt, version, stop);
    report(attempt, { waitMs, renderMs: performance.now() - started });
    if (result.cleanupError) report(attempt, { code: result.cleanupError });
    await queue.finish(
      attempt,
      stop.aborted
        ? {
            code: "CANCELLED",
            stage: "runTurn",
            cleanupError: result.cleanupError,
          }
        : result,
    );
  } finally {
    clearInterval(heartbeat);
  }
  return true;
}
