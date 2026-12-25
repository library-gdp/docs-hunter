import { access, constants, mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupCodex, createCodexProvider, serverCodex } from "./codex";
import { gateway } from "./server";

if (!process.getuid?.() || !process.getgid?.() || !process.env.CODEX_HOME)
  throw Error("Dedicated non-root Codex account required");

const { server, shutdown } = gateway({
  name: "codex",
  cleanup: cleanupCodex,
  async open(id, deadline) {
    const provider = createCodexProvider(await serverCodex());
    return provider.open(id, deadline);
  },
}, async () => {
  const { codexHome } = await serverCodex();
  await access(codexHome, constants.R_OK | constants.W_OK);
  await rmdir(await mkdtemp(join(tmpdir(), "probe-")));
  return true;
});
server.listen(8080, process.env.CODEX_BIND ?? "127.0.0.1");
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
