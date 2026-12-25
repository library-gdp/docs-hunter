#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Playwright invokes this file a second time after checking the pending document.
if [[ ${E2E_WORKER_START:-} == "$PWD/deploy/compose-test.sh" ]]; then
  exec docker compose up -d --no-deps --pull never worker
fi

export COMPOSE_PROJECT_NAME="hunter-test-$(openssl rand -hex 8)"
export COMPOSE_FILE="$PWD/deploy/compose.yaml:$PWD/deploy/compose.test.yaml"
export COMPOSE_DISABLE_ENV_FILE=1
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export CONFIG_FILE="$PWD/apps/acceptance/fixtures.yaml"
# Compose interpolates the production file before removing both binds and the user.
export CODEX_BIN=/unused/bin CODEX_HOME=/unused/home CODEX_UID=1000 CODEX_GID=1000
for service in web auth mcp worker; do
  export "${service^^}_IMAGE=${IMAGE_PREFIX:-docs-hunter}-$service:${IMAGE_TAG:-local}"
done
if [[ ${SKIP_BUILD:-0} != 1 ]]; then
  deploy/compose-build.sh
fi

trap 'docker compose down -v --remove-orphans' EXIT
docker compose up -d --wait db
docker compose run --rm --no-deps --pull never migrate
docker compose up -d --no-deps --wait --pull never web auth mcp
export TEST_DATABASE_URL="postgres://hunter:$POSTGRES_PASSWORD@$(docker compose port db 5432)/hunter"
export E2E_EXTERNAL=1 E2E_WORKER_START="$PWD/deploy/compose-test.sh"
pnpm --filter @hunter/acceptance e2e
