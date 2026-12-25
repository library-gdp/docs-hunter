import { createServer } from "node:http";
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
