import { documentRoot } from "@hunter/data/files";
import { Codex, type CodexOptions } from "@openai/codex-sdk";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { accessSync, constants, mkdirSync, writeFileSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, basename, dirname, isAbsolute } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { instructions, type AgentProvider, type Batch } from "@hunter/renderer";
import { unfinishedReasons } from "./diagnostics";

const project = fileURLToPath(new URL("../agents", import.meta.url));

function homeFor(id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid attempt ID");
  // Codex can include the working directory in model context. Keep the ID private.
  return join(
    tmpdir(),
    "hunter-codex-" + createHash("sha256").update(id).digest("hex"),
  );
}

// Batch threads share --cd. Their private HOME identifies an individual
// native process even if the Node parent exits and its PID is reused.
async function remaining(home: string) {
  const matches: number[] = [];
  async function inspect(entry: string) {
    try {
      const [binary, command, ...args] = (
        await readFile("/proc/" + entry + "/cmdline", "utf8")
      ).split("\0");
      if (basename(binary) !== "codex" || command !== "exec" || !args.includes("--cd")) return;
      const cwd = args[args.indexOf("--cd") + 1];
      if (cwd !== project && cwd !== home) return;
      const env = await readFile("/proc/" + entry + "/environ", "utf8");
      if (env.split("\0").includes("HOME=" + home)) matches.push(Number(entry));
    } catch (error) {
      if (
        !["ENOENT", "ESRCH", "EACCES"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
    }
  }
  // Avoid serial filesystem round trips consuming the cleanup deadline
  // on busy hosts, while bounding the number of open procfs descriptors.
  const entries = (await readdir("/proc")).filter((entry) =>
    /^\d+$/.test(entry),
  );
  for (let i = 0; i < entries.length; i += 16) {
    await Promise.all(entries.slice(i, i + 16).map(inspect));
  }
  return matches;
}

export async function cleanupCodex(id: string) {
  const home = homeFor(id);
  for (const pid of await remaining(home)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  for (let n = 0; n < 10; n++) {
    if (!(await remaining(home)).length) {
      await rm(home, { recursive: true, force: true });
      return;
    }
    await wait(100);
  }
  return "CLEANUP_TIMEOUT" as const;
}

// Resolve once, outside the SDK. Never use a package-manager shim or fall
// back to the SDK's bundled CLI when the server installation is missing.
export async function serverCodex() {
  const codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex");
  if (!isAbsolute(codexHome)) throw new Error("Absolute CODEX_HOME required");
  const binary = (process.env.PATH ?? "")
    .split(":")
    .filter((dir) => isAbsolute(dir) && !dir.split("/").includes("node_modules"))
    .map((dir) => join(dir, "codex"))
    .find((file) => {
      try {
        accessSync(file, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  if (!binary) throw new Error("Server Codex required");
  // The CLI reports its login method on stderr. Never log either stream.
  try {
    const status = await promisify(execFile)(binary, ["login", "status"], {
      env: { HOME: homedir(), CODEX_HOME: codexHome, PATH: "/usr/bin:/bin" },
      timeout: 4500,
      killSignal: "SIGKILL",
    });
    if (!/^Logged in using ChatGPT\r?$/m.test(status.stderr + "\n" + status.stdout))
      throw Error();
  } catch {
    throw new Error("Codex ChatGPT login required");
  }
  return { binary, codexHome };
}

type Client = Pick<Codex, "startThread">;
export function createCodexProvider(
  runtime: { binary: string; codexHome: string },
  createClient: (options: CodexOptions) => Client = (options) =>
    new Codex(options),
): AgentProvider {
  if (process.platform !== "linux")
    throw new Error("Codex cleanup requires Linux procfs");
  return {
    name: "codex",
    cleanup: cleanupCodex,
    async open(id, deadline) {
      if (deadline.signal.aborted) return { code: "CANCELLED" };
      const thread = startThread(runtime, createClient, id);
      const stop = new AbortController();
      return {
        async runTurn(_instructions, renderPrompt, rawDocument, { signal }) {
          const cancel = () => stop.abort();
          signal.addEventListener("abort", cancel, { once: true });
          try {
            signal.throwIfAborted();
            const turn = await thread.run(
              JSON.stringify({ renderPrompt, rawDocument }),
              {
                signal: stop.signal,
              },
            );
            // The SDK can finish reading stdout before turn.completed.
            if (!turn.usage) return { code: "PROVIDER_UNAVAILABLE" };
            return { html: turn.finalResponse };
          } catch (error) {
            if (signal.aborted || stop.signal.aborted)
              return { code: "CANCELLED" };
            const permanent =
              error instanceof Error &&
              /\b(400|401|403|404|413|422)\b|invalid_api_key|context_length_exceeded|invalid_request_error|permission_denied/i.test(
                error.message,
              );
            return {
              code: permanent ? "PROVIDER_REJECTED" : "PROVIDER_UNAVAILABLE",
            };
          } finally {
            signal.removeEventListener("abort", cancel);
          }
        },
        async cancel() {
          stop.abort();
        },
        async close() {
          stop.abort();
          return cleanupCodex(id);
        },
      };
    },
  };
}


export function writeSession(home: string, batch: Batch) {
  const path = join(home, "session.json");
  writeFileSync(path, JSON.stringify({
    batch, root: documentRoot(), url: process.env.DATABASE_URL,
  }), { mode: 0o600, flag: "wx" });
  return path;
}

export async function runBatch(
  runtime: { binary: string; codexHome: string },
  batch: Batch,
  signal: AbortSignal,
  createClient: (options: CodexOptions) => Client = options => new Codex(options),
) {
  const thread = startThread(runtime, createClient, batch.documents[0].id, batch);
  const indices = batch.documents.map((_, i) => i);
  const turn = await thread.run("$render\n" + JSON.stringify({ indices }), { signal });
  return unfinishedReasons(indices.length, turn);
}

function startThread(
  runtime: { binary: string; codexHome: string },
  createClient: (options: CodexOptions) => Client,
  id: string,
  batch?: Batch,
) {
  const home = homeFor(id);
  mkdirSync(home, { mode: 0o700 });
  const client = createClient({
    codexPathOverride: fileURLToPath(
      new URL("./codex-exec.sh", import.meta.url),
    ),
    env: {
      HOME: home,
      CODEX_HOME: runtime.codexHome,
      HUNTER_CODEX: runtime.binary,
      PATH: batch ? dirname(process.execPath) + ":/usr/bin:/bin" : "/usr/bin:/bin",
      ...(batch && { HUNTER_SESSION: writeSession(home, batch) }),
    },
    // Trust only the image's project for this invocation. Quoting the full
    // TOML key preserves dots in checkout paths without editing the login home.
    configOverrides: batch ? [`projects={${JSON.stringify(project)}={trust_level="trusted"}}`] : [],
    config: {
      forced_login_method: "chatgpt",
      project_root_markers: [],
      ...(!batch && { project_doc_max_bytes: 0, developer_instructions: instructions }),
      features: {
        skip_host_skill_discovery: true,
        skill_mcp_dependency_install: false,
        shell_tool: false,
        unified_exec: false,
        view_image: false,
        image_generation: false,
        ...(!batch && { multi_agent: false }),
        plugins: false,
        shell_snapshot: false,
      },
    },
  });
  return client.startThread({
    workingDirectory: batch ? project : home,
    skipGitRepoCheck: true,
    approvalPolicy: "never",
    sandboxMode: "read-only",
    networkAccessEnabled: false,
    webSearchMode: "disabled",
  });
}
