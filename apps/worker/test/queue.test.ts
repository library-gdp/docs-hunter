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
      ])
        await db.query(
          readFileSync(file, "utf8").split("-- Down Migration")[0],
        );
    });
    beforeEach(async () => {
      await db.query(`
      TRUNCATE projects CASCADE;
      WITH p AS (INSERT INTO projects(realm,name) VALUES('r','docs') RETURNING id),
        d AS (INSERT INTO documents(project_id,kind,path) SELECT id,'source','a.md' FROM p RETURNING id),
        v AS (INSERT INTO versions(document_id,seq,title,content,format,render_prompt,directory_path)
          SELECT id,1,'Doc','raw','markdown','table','{}' FROM d RETURNING id)
        INSERT INTO jobs(version_id,user_id,realm,request_id,fingerprint) SELECT id,'u','r','req','f' FROM v;
    `);
    });
    afterAll(async () => {
      await db.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
      await db.end();
    });
    const state = async () =>
      (
        await db.query(
          "SELECT status,attempt,error_code,content,html FROM jobs j JOIN versions v ON v.id=j.version_id",
        )
      ).rows[0];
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
      expect(await queue.renew(last)).toBe(false);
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
      expect(await queue.renew(a)).toBe(true);
      await expire();
      expect(await queue.renew(a)).toBe(false);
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
