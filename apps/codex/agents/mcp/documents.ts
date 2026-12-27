import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readDocument, reference } from "@hunter/data/files";
import { currentAttempt, publish, renderRequest, type ActiveDocument } from "@hunter/renderer";
import project from "../../../../package.json" with { type: "json" };

if (!process.env.HUNTER_SESSION) throw Error("HUNTER_SESSION required");
const manifest = JSON.parse(await readFile(process.env.HUNTER_SESSION, "utf8"));
const batch = renderRequest.parse(manifest.batch);
process.env.DOCUMENT_ROOT = manifest.root;
const db = new Pool({ connectionString: manifest.url, max: 1, statement_timeout: 5000,
  connectionTimeoutMillis: 5000, allowExitOnIdle: true });
const server = new McpServer({ name: "documents", version: project.version });
const index = z.number().int().min(0).max(batch.documents.length - 1);
const response = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});
const failed = { ...response("Document unavailable"), isError: true };

server.registerTool("read_document", {
  description: "Read an assigned document by zero-based index. Repeat with nextOffset until null.",
  inputSchema: { index, offset: z.number().int().nonnegative().optional() },
}, async ({ index, offset = 0 }) => {
  try {
    const { id, rawRef } = batch.documents[index];
    const { rows: [row] } = await db.query<ActiveDocument>(currentAttempt, [id]);
    if (!row || reference(row) !== rawRef) return failed;
    const raw = await readDocument(rawRef);
    let end = offset + 8000;
    if (/^[\uDC00-\uDFFF]$/.test(raw.charAt(end))) end--;
    return response({ format: row.format, renderPrompt: row.render_prompt,
      content: raw.slice(offset, end), nextOffset: end < raw.length ? end : null });
  } catch { return failed; }
});

server.registerTool("finish_document", {
  description: "Publish validated HTML for one index immediately. Omit html to report failure.",
  inputSchema: { index, html: z.string().max(4194304).optional() },
}, async ({ index, html }) => {
  try {
    const changed = await publish(db, batch.documents[index].id,
      html ? { html } : { code: "INVALID_OUTPUT", stage: "runTurn" }, batch.maxAttempts);
    return response({ changed });
  } catch { return failed; }
});
await server.connect(new StdioServerTransport());
