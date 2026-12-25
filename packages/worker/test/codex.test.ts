import { fork } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { type AddressInfo } from "node:net";
import { once } from "node:events";
import { zstdDecompressSync } from "node:zlib";
import { expect, it } from "vitest";
import { Codex } from "@openai/codex-sdk";
import { createCodexProvider, createRenderer } from "../src/index";

// Exercise the native binary and SDK without upstream credentials or requests.
it.runIf(process.platform === "linux")(
  "Codex sends separated instructions without shell or network tools",
  async () => {
    const payloads: { tools?: unknown[]; input: { role: string }[] }[] = [];
    const server = createServer(async (req, res) => {
      if (req.method !== "POST") {
        res.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const data of req) chunks.push(data);
      const encoded = Buffer.concat(chunks);
      const body =
        req.headers["content-encoding"] === "zstd"
          ? zstdDecompressSync(encoded)
          : encoded;
      payloads.push(JSON.parse(body.toString()));
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of [
        { type: "response.created", response: { id: "1" } },
        {
          type: "response.output_item.done",
          item: {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "<p>partial</p>" }],
          },
        },
        {
          type: "response.output_item.done",
          item: {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "<p>final</p>" }],
          },
        },
        {
          type: "response.completed",
          response: {
            id: "1",
            usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 },
          },
        },
      ])
        res.write("data: " + JSON.stringify(event) + "\n\n");
      res.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const baseUrl =
        "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1";
      const provider = createCodexProvider(
        "hunter-fake-key",
        (options) => new Codex({ ...options, baseUrl }),
      );
      const attempt = {
        id: crypto.randomUUID(),
        number: 1,
        jobId: crypto.randomUUID(),
        provider: "codex",
      };
      const result = await createRenderer(provider, 30000).render(attempt, {
        format: "text",
        content: "test-raw-31",
        renderPrompt: "test-prompt-31",
      });
      expect(result).toEqual({ html: "<p>final</p>" });
      expect(payloads).toHaveLength(1);
      const { input, tools } = payloads[0];
      expect(tools ?? []).toHaveLength(0);
      const developer = JSON.stringify(
        input.filter((x) => x.role === "developer"),
      );
      const user = JSON.stringify(input.filter((x) => x.role === "user"));
      expect(developer).toContain("Return only a static HTML fragment");
      for (const value of ["test-raw-31", "test-prompt-31"]) {
        expect(user).toContain(value);
        expect(developer).not.toContain(value);
      }
      for (const value of [attempt.id, attempt.jobId, "hunter-fake-key"])
        expect(JSON.stringify(input)).not.toContain(value);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  },
  40000,
);

// Inspect only the test worker's direct children. The SDK sets --cd to
// the private attempt directory, so the test need not duplicate its hash.
async function nativeTurn(parent: number) {
  const children = await readFile(
    `/proc/${parent}/task/${parent}/children`,
    "utf8",
  );
  for (const pid of children.trim().split(/\s+/)) {
    const cmdline = `/proc/${pid}/cmdline`;
    const args = (await readFile(cmdline, "utf8").catch(() => "")).split("\0");
    if (
      args[0].endsWith("/codex") &&
      args[1] === "exec" &&
      args.includes("--cd")
    ) {
      const home = args[args.indexOf("--cd") + 1];
      expect(existsSync(home)).toBe(true);
      return {
        home,
        alive: async () =>
          (await readFile(cmdline, "utf8").catch(() => ""))
            .split("\0")
            .includes(home),
      };
    }
  }
  throw new Error("Missing native codex exec child");
}

it.runIf(process.platform === "linux")(
  "recovers a killed worker's native turn by attempt and aborts its retry on timeout",
  async () => {
    const requests: ServerResponse[] = [];
    const server = createServer((req, res) => {
      if (req.method !== "POST") return void res.writeHead(404).end();
      req.resume();
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"type":"response.created","response":{"id":"1"}}\n\n');
      requests.push(res);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const provider = createCodexProvider(
      "hunter-fake-key",
      (options) =>
        new Codex({ ...options, baseUrl: `http://127.0.0.1:${port}/v1` }),
    );
    const jobId = crypto.randomUUID();
    const first = crypto.randomUUID();
    const retry = crypto.randomUUID();
    const worker = fork(
      new URL("./codex-child.ts", import.meta.url),
      [first, jobId, String(port)],
      {
        execArgv: ["--import", "tsx"],
        env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
      },
    );
    const exited = once(worker, "exit");
    const stop = new AbortController();
    try {
      await expect.poll(() => requests.length, { timeout: 25000 }).toBe(1);
      const stale = await nativeTurn(worker.pid!);
      worker.kill("SIGKILL");
      expect(await exited).toEqual([null, "SIGKILL"]);

      const result = createRenderer(provider, 25000).render(
        { id: retry, jobId, number: 2, provider: "codex" },
        { format: "text", content: "retry test" },
        stop.signal,
      );
      await expect.poll(() => requests.length, { timeout: 23000 }).toBe(2);
      const active = await nativeTurn(process.pid);
      expect(await stale.alive()).toBe(true);
      expect(await provider.cleanup(first)).toBeUndefined();
      expect(await provider.cleanup(first)).toBeUndefined();
      expect(await stale.alive()).toBe(false);
      expect(existsSync(stale.home)).toBe(false);
      expect(await active.alive()).toBe(true);
      expect(existsSync(active.home)).toBe(true);
      expect(requests[1].destroyed).toBe(false);

      expect(await result).toEqual({
        code: "RENDER_TIMEOUT",
        stage: "runTurn",
      });
      expect(await active.alive()).toBe(false);
      expect(existsSync(active.home)).toBe(false);
      await expect
        .poll(() => requests.every((res) => res.destroyed))
        .toBe(true);
      expect(requests).toHaveLength(2);
    } finally {
      stop.abort();
      if (!worker.killed) worker.kill("SIGKILL");
      await exited;
      server.close();
      server.closeAllConnections();
      await Promise.all([provider.cleanup(first), provider.cleanup(retry)]);
    }
  },
  65000,
);
