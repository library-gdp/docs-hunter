import { Codex, type CodexOptions } from "@openai/codex-sdk";
import { createServer } from "node:http";
import { zstdDecompressSync } from "node:zlib";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createCodexProvider } from "../src/codex";

// Only the loopback fixture uses the SDK dependency's native binary and
// synthetic credentials. Both HOME and CODEX_HOME are disposable.
export function loopback(port: number, codexHome: string) {
  const { runtime, client } = fixture(port, codexHome);
  return createCodexProvider(runtime, client);
}

export function fixture(port: number, codexHome: string) {
  const sdk = createRequire(import.meta.resolve("@openai/codex-sdk"));
  const cli = createRequire(sdk.resolve("@openai/codex/package.json"));
  const platform = cli.resolve(`@openai/codex-linux-${process.arch}/package.json`);
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const binary = join(dirname(platform), "vendor", `${arch}-unknown-linux-musl`, "bin/codex");
  const client = (options: CodexOptions) => {
    const config = { ...options.config };
    delete config.forced_login_method;
    return new Codex({
      ...options,
      config,
      apiKey: "hunter-fake-key",
      baseUrl: `http://127.0.0.1:${port}/v1`,
    });
  };
  return { runtime: { binary, codexHome }, client };
}

export type Payload = { tools?: unknown[]; input: { role?: string; type?: string }[] };

// The real CLI makes another request with the MCP result after each tool call.
export function responses(output: (request: Payload) => unknown[]) {
  let sequence = 0;
  return createServer(async (req, res) => {
    if (req.method !== "POST") return void res.writeHead(404).end();
    const chunks: Buffer[] = [];
    for await (const data of req) chunks.push(data);
    const encoded = Buffer.concat(chunks);
    const body = req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(encoded) : encoded;
    const items = output(JSON.parse(body.toString()));
    const id = String(++sequence);
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [
      { type: "response.created", response: { id } },
      ...items.map(item => ({ type: "response.output_item.done", item })),
      {
        type: "response.completed",
        response: { id, usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } },
      },
    ]) res.write("data: " + JSON.stringify(event) + "\n\n");
    res.end();
  });
}
