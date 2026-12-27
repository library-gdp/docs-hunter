import type { Thread } from "@openai/codex-sdk";
import { fork } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { type AddressInfo } from "node:net";
import { once } from "node:events";
import { zstdDecompressSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loopback, fixture } from "./loopback";
import { createCodexProvider, serverCodex, runBatch } from "../src/codex";
import { createRenderer } from "@hunter/renderer";

let codexHome: string;
beforeEach(async () => {
  codexHome = await mkdtemp(join(tmpdir(), "hunter-test-codex-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(codexHome, { recursive: true, force: true });
});

// Exercise the native binary and SDK without upstream credentials or requests.
it.runIf(process.platform === "linux")(
  "isolates single turns and discovers the full rendering project from its working directory",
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
      await writeFile(join(codexHome, "config.toml"), "invalid config!");
      const provider = loopback((server.address() as AddressInfo).port, codexHome);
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
        expect(JSON.stringify(input).includes(value), value).toBe(false);

      vi.stubEnv("DOCUMENT_ROOT", codexHome);
      vi.stubEnv("DATABASE_URL", "postgres://private-test-url");
      const { runtime, client } = fixture((server.address() as AddressInfo).port, codexHome);
      const id = crypto.randomUUID();
      try {
        await runBatch(runtime, {
          timeoutMs: 3600000, maxAttempts: 3, documents: [{ id, rawRef: "private-ref" }],
        }, AbortSignal.timeout(30000), client);
        expect(payloads).toHaveLength(2);
        const request = JSON.stringify(payloads.at(-1));
        expect(request).toContain(`<cwd>${join(import.meta.dirname, "../agents")}</cwd>`);
        expect(request).toContain("Render every assigned document");
        expect(request).toContain("render/SKILL.md");
        expect(request).toContain("Preserve the source language");
        expect(request).toContain("Optional script-free HTML quality reviewer");
        expect(request).toContain("show-modal");
        expect(request).toContain("data-note");
        expect(request).toContain("mcp__documents");
        expect(request).not.toMatch(/private-test-url|private-ref|hunter-fake-key/);
      } finally {
        await provider.cleanup(id);
      }
    } finally {
      server.close();
      server.closeAllConnections();
    }
  },
  70000,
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
    const provider = loopback(port, codexHome);
    const jobId = crypto.randomUUID();
    const first = crypto.randomUUID();
    const retry = crypto.randomUUID();
    const worker = fork(
      new URL("./codex-child.ts", import.meta.url),
      [first, jobId, String(port), codexHome],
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

it.runIf(process.platform === "linux")(
  "uses only the server's ChatGPT login and keeps credentials out of the CLI environment",
  async () => {
    vi.stubEnv("HOME", codexHome);
    vi.stubEnv("CODEX_HOME", undefined);
    vi.stubEnv("PATH", codexHome);
    vi.stubEnv("OPENAI_API_KEY", "ignored");
    vi.stubEnv("CODEX_API_KEY", "ignored");
    vi.stubEnv("DATABASE_URL", "ignored");
    await expect(serverCodex()).rejects.toThrow("Server Codex required");

    const binary = join(codexHome, "codex");
    const stub = (status: string, exit = 0) =>
      writeFile(
        binary,
        `#!/bin/sh
set -e
[ "$*" = "login status" ]
[ -z "$OPENAI_API_KEY$CODEX_API_KEY$DATABASE_URL" ]
echo "${status}" >&2
exit ${exit}
`,
        { mode: 0o700 },
      );
    await stub("Not logged in", 1);
    await expect(serverCodex()).rejects.toThrow("Codex ChatGPT login required");
    await stub("Logged in using API key: private");
    await expect(serverCodex()).rejects.toThrow("Codex ChatGPT login required");
    await stub("Logged in using ChatGPT");
    expect(await serverCodex()).toEqual({
      binary,
      codexHome: join(codexHome, ".codex"),
    });
    vi.stubEnv("CODEX_HOME", codexHome);
    const provider = createCodexProvider(await serverCodex(), (options) => {
      expect(options.apiKey).toBeUndefined();
      expect(options.config?.forced_login_method).toBe("chatgpt");
      expect(options.env).toEqual({
        HOME: expect.stringContaining("hunter-codex-"),
        CODEX_HOME: codexHome,
        HUNTER_CODEX: binary,
        PATH: "/usr/bin:/bin",
      });
      throw new Error("fixture complete");
    });
    const id = crypto.randomUUID();
    try {
      const signal = new AbortController().signal;
      await expect(provider.open(id, { signal, at: Date.now() + 5000 }))
        .rejects.toThrow("fixture complete");
    } finally {
      await provider.cleanup(id);
    }
  },
);

const attempt = {
  id: crypto.randomUUID(),
  number: 1,
  jobId: "job",
  provider: "codex",
};
const version = {
  format: "text",
  content: "secret",
  renderPrompt: "table",
} as const;

it.runIf(process.platform === "linux")("isolates Codex, never accepts a partial response and starts a new thread on retry", async () => {
  const run = vi
    .fn()
    .mockResolvedValueOnce({ usage: null, finalResponse: "<p>partial</p>" })
    .mockResolvedValueOnce({ usage: {}, finalResponse: "<p>final</p>" });
  const startThread = vi.fn(() => ({ run }) as unknown as Thread);
  const provider = createCodexProvider({binary: "/unused/codex", codexHome: "/unused"}, () => ({ startThread }));
  const renderer = createRenderer(provider, 5000);
  expect(await renderer.render(attempt, version)).toEqual({
    stage: "runTurn",
    code: "PROVIDER_UNAVAILABLE",
  });
  expect(
    await renderer.render(
      { ...attempt, id: crypto.randomUUID(), number: 2 },
      version,
    ),
  ).toEqual({ html: "<p>final</p>" });
  expect(startThread).toHaveBeenCalledTimes(2);
  expect(startThread).toHaveBeenCalledWith(
    expect.objectContaining({
      sandboxMode: "read-only",
      approvalPolicy: "never",
      networkAccessEnabled: false,
      webSearchMode: "disabled",
    }),
  );
  expect(run).toHaveBeenCalledTimes(2);
  for (const [input, options] of run.mock.calls) {
    expect(JSON.parse(input)).toEqual({
      renderPrompt: "table",
      rawDocument: { format: "text", content: "secret" },
    });
    expect(options.signal.aborted).toBe(true);
  }
  await provider.cleanup(attempt.id);
});
