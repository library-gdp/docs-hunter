#!/usr/bin/env bash
set -euo pipefail
unset DATABASE_URL CODEX_GATEWAY_URL CODEX_IMAGE CODEX_HOME CODEX_UID CODEX_GID
node deploy/compose-test.mjs
export CONFIG_PATH="$PWD/docs-hunter.yaml"
pnpm typecheck
password=$(openssl rand -hex 16)
db=$(docker run -d --rm -p 127.0.0.1::5432 -e POSTGRES_PASSWORD="$password" postgres:17)
trap 'docker stop "$db" >/dev/null' EXIT
for i in {1..60}; do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
docker exec "$db" pg_isready -h 127.0.0.1 -U postgres
address=$(docker port "$db" 5432/tcp)
export TEST_DATABASE_URL="postgres://postgres:$password@$address/postgres"
pnpm test
