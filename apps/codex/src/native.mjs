// Resolve the native optional dependency pinned by the SDK for this architecture.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { symlinkSync } from "node:fs";
const sdk = createRequire(import.meta.resolve("@openai/codex-sdk"));
const cli = createRequire(sdk.resolve("@openai/codex/package.json"));
const platform = cli.resolve(`@openai/codex-linux-${process.arch}/package.json`);
const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
symlinkSync(join(dirname(platform), "vendor", `${arch}-unknown-linux-musl`, "bin/codex"), "/usr/local/bin/codex");
