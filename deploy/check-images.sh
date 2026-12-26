#!/bin/sh
# Validate the runtime users and native CLI without credentials or model access.
set -eu
prefix=${IMAGE_PREFIX:-docs-hunter}
tag=${IMAGE_TAG:-local}
docker run --rm --network none --user node "$prefix-app:$tag" sh -ec '
  test ! -e /usr/local/bin/codex
  test ! -d /var/lib/codex
  test -z "$(find node_modules/.pnpm -name "@openai+codex*")"
'
docker run --rm --init --user 1201:1202 --network none -e HOME=/tmp -e CODEX_HOME=/var/lib/codex --tmpfs /var/lib/codex:uid=1201,gid=1202,mode=0700 "$prefix-codex:$tag" sh -ec '
  test "$(id -u)" != 0
  test -z "${DATABASE_URL:-}"
  test -r agents/AGENTS.md
  test -r agents/skills/render/SKILL.md
  test -r agents/mcp/documents.ts
  test -r agents/subagents/reviewer.toml
  codex --version
  node --import tsx src/main.ts &
  pid=$!
  trap "kill $pid" EXIT
  node --input-type=module << "JS"
import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
const probe = path => fetch("http://127.0.0.1:8080/" + path, { signal: AbortSignal.timeout(7000) });
for (let i = 0; i < 60; i++) {
  const res = await probe("healthz").catch(() => null);
  if (res) {
    assert.equal(res.status, 200);
    assert.equal((await probe("readyz")).status, 503);
    process.exit(0);
  }
  await setTimeout(500);
}
throw Error("Gateway did not start");
JS
'
