import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { documentRoot } from "@hunter/data/files";
import type { Batch } from "@hunter/renderer";

export function harness(home: string, batch: Batch) {
  const manifest = join(home, "session.json");
  writeFileSync(manifest, JSON.stringify({
    batch, root: documentRoot(), url: process.env.DATABASE_URL,
  }), { mode: 0o600, flag: "wx" });
  // Explicitly load only the bundled instructions, independent of host discovery.
  const developer_instructions = ["AGENTS.md", "skills/render/SKILL.md"]
    .map(path => readFileSync(new URL(path, import.meta.url), "utf8")).join("\n");
  return {
    developer_instructions,
    mcp_servers: {
      documents: {
        command: process.execPath,
        args: ["--import", import.meta.resolve("tsx"),
          fileURLToPath(new URL("mcp/documents.ts", import.meta.url)), manifest],
        required: true,
      },
    },
  };
}
