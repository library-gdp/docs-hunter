#!/bin/sh
# Validate the runtime users and native CLI without credentials or model access.
set -eu
cd "$(dirname "$0")/.."
prefix=${IMAGE_PREFIX:-docs-hunter}
tag=${IMAGE_TAG:-local}
if [ -n "${IMAGE_BUILD:-}" ]; then
  for image in app codex; do
    labels=$(bash deploy/image-labels.sh "$prefix-$image:$tag")
    [ "$labels" = "$tag:$IMAGE_REVISION:$IMAGE_BUILD" ] || { echo "Unexpected $image labels: $labels" >&2; exit 1; }
    docker run --rm --network none --user node -e IMAGE_TAG "$prefix-$image:$tag" node -e '
      const assert = require("node:assert/strict")
      for (const file of require("node:fs").globSync(["/srv/package.json", "/srv/{apps,packages}/*/package.json"])) {
        assert.equal(require(file).version, process.env.IMAGE_TAG, file)
      }
    '
  done
fi
docker run --rm --network none --user node "$prefix-app:$tag" sh -ec '
  test ! -e /usr/local/bin/codex
  test ! -d /var/lib/codex
  test ! -d /srv/apps/codex/agents
  test -z "$(find node_modules/.pnpm -name "@openai+codex*")"
'
# Compare the complete project, including dot directories and future additions.
COPYFILE_DISABLE=1 tar -C apps/codex/agents -cf - . |
docker run --rm -i --init --user 1201:1202 --network none -e HOME=/tmp -e CODEX_HOME=/var/lib/codex --tmpfs /var/lib/codex:uid=1201,gid=1202,mode=0700 "$prefix-codex:$tag" sh -ec '
  test "$(id -u)" != 0
  test -z "${DATABASE_URL:-}"
  test "$PWD" = /srv/apps/codex/agents
  test ! -w .
  mkdir /tmp/expected
  tar -C /tmp/expected -xf -
  diff -r /tmp/expected .
  codex --version
  node --import tsx ../src/main.ts &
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
