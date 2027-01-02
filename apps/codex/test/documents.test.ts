import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Batch } from "@hunter/renderer";
import { Pool } from "pg";
import { expect, it, onTestFinished, vi } from "vitest";
import { DocumentService, provisionProject } from "@hunter/data";
import { Queue } from "../../worker/src/queue";
import { finishBatch } from "../src/results";
import { cleanupCodex, runBatch, writeSession } from "../src/codex";
import { fixture, responses } from "./loopback";
import manifest from "../../../package.json" with { type: "json" };

async function documentFixture() {
  const schema = "batch_" + crypto.randomUUID().replaceAll("-", "");
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.searchParams.set("options", "-c search_path=" + schema);
  const db = new Pool({ connectionString: url.href });
  const home = await mkdtemp(join(tmpdir(), "batch-"));
  vi.stubEnv("DATABASE_URL", url.href);
  vi.stubEnv("DOCUMENT_ROOT", join(home, "volume"));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await db.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await db.end();
    await rm(home, { recursive: true, force: true });
  });
  await db.query("CREATE SCHEMA " + schema);
  for (const file of ["packages/data/migrations/1798156800000_documents.sql",
    "packages/data/migrations/1798714400000_failure_reason.sql",
    "apps/worker/migrations/1798156800001_worker.sql",
    "apps/worker/migrations/1798156800002_deploy_interruptions.sql"])
    await db.query(await readFile(new URL("../../../" + file, import.meta.url), "utf8"));
  await db.query("ALTER TABLE versions DROP COLUMN content, DROP COLUMN html");
  const actor = { realm: "r", userId: "u", scopes: ["read", "write"] };
  const service = new DocumentService(db, "https://docs.example");
  const project = "test";
  await provisionProject(db, { ...actor, project, read: true, write: true });
  const submit = (requestId: string) => service.upload_workflow_document(actor, {
    project, runId: "run", taskName: "task", title: "doc", requestId, format: "text",
    content: "raw-" + requestId, directoryPath: ["한글"],
  });
  return { db, home, actor, service, submit };
}

function documentTransport(home: string, batch: Batch) {
  return new StdioClientTransport({
    command: process.execPath,
    cwd: join(import.meta.dirname, "../agents"),
    args: ["--import", "tsx", "mcp/documents.ts"],
    env: { HUNTER_SESSION: writeSession(home, batch) },
  });
}

it.skipIf(!process.env.TEST_DATABASE_URL)("embeds the render skill's own viewer once through finish_document", async () => {
  const { db, home, actor, service, submit } = await documentFixture();
  const { projectId, documentId, versionId } = await submit("diagrams");
  const skill = new URL("../agents/.agents/skills/render/", import.meta.url);
  const viewer = await readFile(new URL("scripts/diagram-viewer.js", skill), "utf8");
  const graph = '<div class="diagram">{"title":"Flow","nodes":[["a","Start"],["b","End"]],"edges":[["a","b"]]}</div>';
  await new Queue(db, 1).dispatch({
    name: "codex", async ready() { return true; }, async cleanup() {},
    async dispatch(batch) {
      const client = new Client({ name: "test", version: "1" });
      try {
        await client.connect(documentTransport(home, batch));
        const result = await client.callTool({ name: "finish_document", arguments: { index: 0, html: graph + graph } });
        expect(result.isError).toBeFalsy();
      } finally {
        await client.close();
      }
    },
  });
  const published = await service.version(actor, { projectId, documentId, versionId });
  expect(published.status).toBe("ready");
  expect(published.html?.split(viewer)).toHaveLength(2);
  expect(published.html?.match(/<script\b/g)).toHaveLength(1);
}, 15000);

it.skipIf(!process.env.TEST_DATABASE_URL)("publishes each document through the bundled MCP in isolation", async () => {
  const { db, home, actor, service, submit } = await documentFixture();
  const client = new Client({ name: "test", version: "1" });
  try {
    const receipts = [await submit("a"), await submit("b"), await submit("c")];
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await new Queue(db, 1).dispatch({
      name: "codex", async ready() { return true; }, async cleanup() {},
      async dispatch(batch) {
        expect(batch.documents).toHaveLength(3);
        expect(batch.documents[0].rawRef).toContain("/task-document/raw/한글/");
        await client.connect(documentTransport(home, batch));
        expect(client.getServerVersion()).toMatchObject({ name: "documents", version: manifest.version });
        const read = await client.callTool({ name: "read_document", arguments: { index: 0 } });
        expect(JSON.stringify(read.content)).toContain("raw-");
        const finish = (index: number, html: string) =>
          client.callTool({ name: "finish_document", arguments: { index, html } });
        expect((await finish(3, "<p>outside</p>")).isError).toBe(true);
        await finish(0, "<p>first</p>");
        await finish(0, "<p>overwrite</p>");
        const versions = () => Promise.all(receipts.map(({ projectId, documentId, versionId }) =>
          service.version(actor, { projectId, documentId, versionId })));
        expect((await versions()).map(v => v.status).sort()).toEqual(["ready", "rendering", "rendering"]);
        await finish(1, "<script>bad</script>");
        await finishBatch(db, batch, new AbortController().signal, 1337, ["TURN_FAILED", "TURN_FAILED", "READ_FAILED"]);
        expect(await versions()).toEqual(expect.arrayContaining([
          expect.objectContaining({ status: "ready", html: "<p>first</p>" }),
          expect.objectContaining({ status: "failed", errorCode: "UNSAFE_HTML", html: null }),
          expect.objectContaining({ status: "failed", errorCode: "PROVIDER_UNAVAILABLE", html: null }),
        ]));
        for (const { jobId } of receipts) await service.get_render_status(actor, { jobId });
      },
    });
    const logs = [...info.mock.calls, ...error.mock.calls].map(([line]) => JSON.parse(line));
    const outcomes = logs.filter(x => ["render.ready", "render.failed"].includes(x.event));
    expect(outcomes).toHaveLength(3);
    expect(outcomes.map(x => x.jobId).sort()).toEqual(receipts.map(r => r.jobId).sort());
    expect(outcomes).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: "render.ready", durationMs: 1337, number: 1 }),
      expect.objectContaining({ event: "render.failed", code: "UNSAFE_HTML", level: "error" }),
      expect.objectContaining({ event: "render.failed", code: "PROVIDER_UNAVAILABLE", reason: "READ_FAILED" }),
    ]));
    expect(logs.filter(x => x.reason).map(x => [x.event, x.jobId, x.reason]).sort()).toEqual([
      ["document.status", outcomes.find(x => x.reason).jobId, "READ_FAILED"],
      ["render.failed", outcomes.find(x => x.reason).jobId, "READ_FAILED"],
    ]);
    expect(JSON.stringify(logs)).not.toMatch(/한글|raw-|<script>|postgres:|first|overwrite/);
  } finally {
    vi.restoreAllMocks();
    await client.close();
  }
}, 15000);

it.skipIf(process.platform !== "linux" || !process.env.TEST_DATABASE_URL)(
  "reads and publishes a workflow document through the non-interactive Codex CLI",
  async () => {
    const { db, home, actor, service, submit } = await documentFixture();
    const receipt = await submit("headless");
    const html = "<p>Published</p>";
    let step = 0;
    let read = false;
    const server = responses(({ input }) => {
      const tool = (name: string, args: object) => ({
        type: "function_call", namespace: "mcp__documents", name,
        call_id: "call_" + step, arguments: JSON.stringify(args),
      });
      if (++step === 1) return [tool("read_document", { index: 0 })];
      if (step === 2) {
        read = input.some(item => item.type === "function_call_output" && JSON.stringify(item).includes("raw-headless"));
        return [tool("finish_document", { index: 0, html })];
      }
      return [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "1" }] }];
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const { runtime, client } = fixture((server.address() as AddressInfo).port, home);
      await new Queue(db, 1).dispatch({
        name: "codex", async ready() { return true; }, async cleanup() {},
        async dispatch(batch) {
          const signal = AbortSignal.timeout(35000);
          try {
            const reasons = await runBatch(runtime, batch, signal, client);
            await finishBatch(db, batch, signal, 0, reasons);
          } finally {
            await cleanupCodex(batch.documents[0].id);
          }
        },
      });
      expect(read).toBe(true);
      const { projectId, documentId, versionId } = receipt;
      expect(await service.version(actor, { projectId, documentId, versionId })).toMatchObject({ status: "ready", html });
    } finally {
      server.close();
      server.closeAllConnections();
    }
  },
  45000,
);
