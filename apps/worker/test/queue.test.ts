import { readDocument, reference, writeDocument } from "@hunter/data/files";
import { readFileSync } from "node:fs";
import { requeueInterrupted } from "../src/queue";
import { Pool } from "pg";
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  beforeEach,
  afterAll,
} from "vitest";
import {
  Queue,
  processOne,
  createRenderer,
  type AgentProvider,
} from "../src/index";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "PostgreSQL leases and publication",
  () => {
    const schema = "worker_" + crypto.randomUUID().replaceAll("-", "");
    const db = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      options: "-c search_path=" + schema,
    });
    const queue = new Queue(db, 2);
    beforeAll(async () => {
      await db.query("CREATE SCHEMA " + schema);
      for (const file of [
        process.env.DATA_MIGRATION_PATH ??
          new URL(
            "../../../packages/data/migrations/1798156800000_documents.sql",
            import.meta.url,
          ),
        new URL("../migrations/1798156800001_worker.sql", import.meta.url),
        new URL("../migrations/1798156800002_deploy_interruptions.sql", import.meta.url),
        new URL("../../../packages/data/migrations/1798714400000_failure_reason.sql", import.meta.url),
      ])
        await db.query(
          readFileSync(file, "utf8").split("-- Down Migration")[0],
        );
      await db.query("ALTER TABLE versions DROP COLUMN content, DROP COLUMN html");
    });
    beforeEach(async () => {
      await db.query(`
      TRUNCATE projects CASCADE;
      WITH p AS (INSERT INTO projects(realm,name) VALUES('r','docs') RETURNING id),
        d AS (INSERT INTO documents(project_id,kind,path) SELECT id,'source','a.md' FROM p RETURNING id),
        v AS (INSERT INTO versions(document_id,seq,title,format,render_prompt,directory_path)
          SELECT id,1,'Doc','markdown','table','{}' FROM d RETURNING id)
        INSERT INTO jobs(version_id,user_id,realm,request_id,fingerprint) SELECT id,'u','r','req','f' FROM v;
    `);
      await writeDocument(reference(await stateRow()), "raw");
    });
    afterAll(async () => {
      await db.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
      await db.end();
    });
    const stateRow = async () => (await db.query(`
      SELECT j.*,d.project_id,d.kind,v.directory_path FROM jobs j
      JOIN versions v ON v.id=j.version_id JOIN documents d ON d.id=v.document_id`)).rows[0];
    const state = async () => {
      const row = await stateRow();
      return { ...row, content: await readDocument(reference(row)),
        html: row.status === "ready" ? await readDocument(reference(row, row.attempt)) : null };
    };
    it("distinguishes a lost acknowledgement from a retry and a final failure", async () => {
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const adapter = { name: "codex", async ready() { return true; }, async cleanup() {},
        async dispatch(): Promise<void> { throw Error("private upstream error"); } };
      try {
        const { id: jobId } = await stateRow();
        await expect(queue.dispatch(adapter)).rejects.toThrow("private upstream");
        expect((await state()).status).toBe("rendering");
        await expire();
        await queue.recover();
        await due();
        await queue.dispatch({ ...adapter, async dispatch() { return "busy" as const; } });
        expect(await state()).toMatchObject({ status: "failed", failure_reason: "DISPATCH_BUSY" });
        const failures = error.mock.calls.map(([line]) => JSON.parse(line));
        expect(failures).toMatchObject([
          { event: "render.dispatch_unknown", jobId, number: 1 },
          { event: "render.retry", jobId, number: 1, code: "LEASE_EXPIRED" },
          { event: "render.failed", jobId, number: 2, code: "PROVIDER_UNAVAILABLE", reason: "DISPATCH_BUSY" },
        ]);
        expect(info.mock.calls.map(([line]) => JSON.parse(line))).toMatchObject([
          { event: "render.claimed", jobId, number: 1, waitMs: expect.any(Number) },
          { event: "render.claimed", jobId, number: 2, waitMs: expect.any(Number) },
        ]);
        expect(JSON.stringify([...info.mock.calls, ...error.mock.calls])).not.toMatch(/private|table|a.md/);
      } finally {
        vi.restoreAllMocks();
      }
    });
    it("logs transient causes without carrying them over to a later publication", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const first = (await queue.claim("codex"))!;
        const failure = { code: "PROVIDER_UNAVAILABLE", stage: "runTurn", reason: "RATE_LIMIT" } as const;
        await queue.finish(first, failure);
        expect(JSON.parse(error.mock.calls[0][0])).toMatchObject({
          event: "render.retry", jobId: first.jobId, reason: "RATE_LIMIT", number: 1,
        });
        expect(await state()).toMatchObject({ status: "queued", failure_reason: null });
        await due();
        await queue.finish((await queue.claim("codex"))!, { html: "<p>ok</p>" });
        expect(await queue.finish(first, failure)).toBe(false);
        expect(await state()).toMatchObject({ status: "ready", failure_reason: null });
        expect(error).toHaveBeenCalledTimes(1);
      } finally {
        error.mockRestore();
      }
    });
    it("dispatches 73 jobs in eight sessions and skips unexpired work", async () => {
      await db.query(`WITH v AS (
        INSERT INTO versions(document_id,seq,title,format,directory_path)
        SELECT d.id,n,'title','text','{}' FROM documents d,generate_series(2,73) n RETURNING id)
        INSERT INTO jobs(version_id,user_id,realm,request_id,fingerprint)
        SELECT id,'u','r',id::text,'f' FROM v`);
      const sizes: number[] = [];
      const adapter = { name: "codex", async ready() { return true; }, async cleanup() {},
        async dispatch({ documents }: import("@hunter/renderer").Batch) {
          sizes.push(documents.length);
          expect(documents[0].rawRef).toContain("/normal-document/raw/");
        } };
      while (await queue.dispatch(adapter)) {}
      expect(sizes).toEqual([10,10,10,10,10,10,10,3]);
      expect((await db.query("SELECT count(*)::int n FROM jobs WHERE lease_until>now()+interval '59 minutes'")).rows[0].n).toBe(73);
      await queue.recover();
      expect(await queue.dispatch(adapter)).toBe(false);
    });
    const due = () => db.query("UPDATE jobs SET available_at=now()");
    const expire = () => db.query("UPDATE jobs SET lease_until=now()");
    it("restarts the final attempt and leaves published output intact", async () => {
      const single = new Queue(db, 1);
      const old = (await single.claim("old"))!;
      await single.finish(old, { code: "CANCELLED", stage: "runTurn" });
      expect(await requeueInterrupted(db)).toBe(1);
      const next = (await single.claim("new"))!;
      expect(next.jobId).toBe(old.jobId);
      expect(next.id).not.toBe(old.id);
      expect(await single.finish(next, { html: "<p>done</p>" })).toBe(true);
      expect(await requeueInterrupted(db)).toBe(0);
      expect(await state()).toMatchObject({ status: "ready", html: "<p>done</p>" });
    });
    it("preserves the retry budget and fences interrupted attempts across deployments", async () => {
      expect(await requeueInterrupted(db)).toBe(0);
      const first = (await queue.claim("old"))!;
      expect(await requeueInterrupted(db)).toBe(1);
      expect(await requeueInterrupted(db)).toBe(0);
      const second = (await queue.claim("new"))!;
      expect(await queue.finish(first, { html: "<p>late</p>" })).toBe(false);
      await queue.finish(second, { code: "RENDER_TIMEOUT", stage: "runTurn" });
      expect(await state()).toMatchObject({ status: "queued", error_code: null });
      await due();
      const last = (await queue.claim("new"))!;
      expect(await requeueInterrupted(db)).toBe(1);
      const resumed = (await queue.claim("new"))!;
      expect(resumed.number).toBe(last.number + 1);
      expect(await queue.finish(last, { html: "<p>stale</p>" })).toBe(false);
      const cleanup = vi.fn(async () => {});
      await queue.reclaim(new Map([["old", { cleanup }]]));
      expect(cleanup).toHaveBeenCalledWith(first.id);
      await expire();
      await queue.recover();
      expect(await state()).toMatchObject({ status: "failed", error_code: "LEASE_EXPIRED" });
      expect(await requeueInterrupted(db)).toBe(0);
    });
    it("allows a retry after lease expiry following a deployment", async () => {
      await queue.claim("old");
      await requeueInterrupted(db);
      await queue.claim("new");
      await expire();
      await queue.recover();
      expect(await state()).toMatchObject({ status: "queued", error_code: null });
      await due();
      const last = (await queue.claim("new"))!;
      await queue.finish(last, { code: "RENDER_TIMEOUT", stage: "runTurn" });
      expect(await state()).toMatchObject({ status: "failed", error_code: "RENDER_TIMEOUT" });
    });
    it("has one winner, recovers by original provider and fences stale results", async () => {
      const claims = (
        await Promise.all([queue.claim("old"), queue.claim("old")])
      ).filter(Boolean);
      expect(claims).toHaveLength(1);
      const a = claims[0]!;
      await expire();
      expect(await queue.finish(a, { html: "<p>late</p>" })).toBe(false);
      await queue.recover();
      expect(await queue.claim("new")).toBeUndefined();
      await due();
      const b = (await queue.claim("new"))!;
      expect(b.id).not.toBe(a.id);
      const cleanup = vi.fn(async () => {});
      await queue.reclaim(
        new Map([["old", { name: "old", cleanup, open: vi.fn() }]]),
      );
      expect(cleanup).toHaveBeenCalledExactlyOnceWith(a.id);
      expect(
        await queue.finish(a, { stage: "open", code: "PROVIDER_REJECTED" }),
      ).toBe(false);
      expect(await queue.finish(b, { html: "<p>new</p>" })).toBe(true);
      expect(await queue.finish(a, { html: "<p>old</p>" })).toBe(false);
      expect(await state()).toMatchObject({
        status: "ready",
        attempt: 2,
        html: "<p>new</p>",
        content: "raw",
      });
    });
    it("keeps version input across transient retries, rejects event handlers and retries cleanup separately", async () => {
      const runTurn = vi
        .fn()
        .mockResolvedValueOnce({ code: "PROVIDER_UNAVAILABLE" })
        .mockResolvedValueOnce({ html: "<p onclick='x'>unsafe</p>" });
      const provider: AgentProvider = {
        name: "fake",
        cleanup: vi.fn(async () => {}),
        open: vi.fn(async () => ({
          runTurn,
          cancel: async () => {},
          close: async () => "CLEANUP_FAILED" as const,
        })),
      };
      const renderer = createRenderer(provider, 1000);
      await processOne(queue, provider.name, renderer);
      expect(await state()).toMatchObject({
        status: "queued",
        attempt: 1,
        error_code: null,
      });
      await due();
      await processOne(queue, provider.name, renderer);
      expect(await state()).toMatchObject({
        status: "failed",
        attempt: 2,
        error_code: "UNSAFE_HTML",
        content: "raw",
        html: null,
      });
      expect(provider.open).toHaveBeenCalledTimes(2);
      expect(runTurn).toHaveBeenCalledTimes(2);
      for (const [, prompt, raw] of runTurn.mock.calls) {
        expect(prompt).toBe("table");
        expect(raw).toEqual({ format: "markdown", content: "raw" });
      }
      const providers = new Map([[provider.name, provider]]);
      await queue.reclaim(providers);
      await queue.reclaim(providers);
      await queue.reclaim(providers);
      expect(provider.cleanup).toHaveBeenCalledTimes(2);
      expect(await queue.claim("fake")).toBeUndefined();
    });
    it("leaves cancelled work for recovery and terminates after the lease retry limit", async () => {
      for (let i = 0; i < 2; i++) {
        await due();
        const a = (await queue.claim("fake"))!;
        await queue.finish(a, { code: "CANCELLED", stage: "runTurn" });
        expect(await state()).toMatchObject({
          status: "rendering",
          error_code: null,
        });
        await expire();
        await queue.recover();
      }
      expect(await state()).toMatchObject({
        status: "failed",
        error_code: "LEASE_EXPIRED",
        content: "raw",
        html: null,
      });
    });
  },
);
