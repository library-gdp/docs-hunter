import { Codex } from "@openai/codex-sdk";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createCodexProvider } from "../src/codex";

// Only the loopback fixture uses the SDK dependency's native binary and
// synthetic credentials. Both HOME and CODEX_HOME are disposable.
export function loopback(port: number, codexHome: string) {
  const sdk = createRequire(import.meta.resolve("@openai/codex-sdk"));
  const cli = createRequire(sdk.resolve("@openai/codex/package.json"));
  const platform = cli.resolve(`@openai/codex-linux-${process.arch}/package.json`);
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const binary = join(dirname(platform), "vendor", `${arch}-unknown-linux-musl`, "bin/codex");
  return createCodexProvider({ binary, codexHome }, (options) => {
    const config = { ...options.config };
    delete config.forced_login_method;
    return new Codex({
      ...options,
      config,
      apiKey: "hunter-fake-key",
      baseUrl: `http://127.0.0.1:${port}/v1`,
    });
  });
}
