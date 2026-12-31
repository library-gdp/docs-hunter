#!/usr/bin/env bash
# Integration test on a trusted Docker host. Copy only public configuration.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp compose.yaml config.alloy entrypoint.sh validate.sh "$work/"
mkdir "$work/test"
cp test/*.mjs test/compose.yaml ../../packages/data/src/log.ts "$work/test/"
cd "$work"
export COMPOSE_PROJECT_NAME="hunter-alloy-test-$(openssl rand -hex 6)"
export COMPOSE_FILE="$PWD/compose.yaml:$PWD/test/compose.yaml" COMPOSE_DISABLE_ENV_FILE=1
export ALLOY_TEST_NETWORK="$COMPOSE_PROJECT_NAME-loki"
export LOG_PROJECT="$COMPOSE_PROJECT_NAME" LOG_ENVIRONMENT=test LOG_HOST=test-host
export LOKI_PUSH_URL=http://loki:3100/loki/api/v1/push
unset PUSH_USER
oneoff=
other() { docker compose -p "$COMPOSE_PROJECT_NAME-other" "$@"; }
cleanup() {
  if [[ $? != 0 ]]; then docker compose logs --tail=30 alloy loki >&2 || true; fi
  if [[ -n ${oneoff:-} ]]; then docker stop "$oneoff" >/dev/null || true; fi
  other down -v --remove-orphans || true
  docker compose down -v --remove-orphans || true
  docker network rm "$ALLOY_TEST_NETWORK" >/dev/null || true
  rm -rf "$work"
}
docker network create --internal "$ALLOY_TEST_NETWORK" >/dev/null
trap cleanup EXIT

bash validate.sh
for invalid in http://other:3100/loki/api/v1/push http://loki:3100/loki/api/v1/query https://proxy/loki/api/v1/push; do
  if LOKI_PUSH_URL="$invalid" bash validate.sh >rejected.log 2>&1; then
    echo 'Accepted unexpected push URL' >&2
    exit 1
  fi
  grep -q 'Expected LOKI_PUSH_URL=' rejected.log
done
if LOG_HOST='' docker compose config --quiet >/dev/null 2>&1; then
  echo 'Accepted empty host' >&2
  exit 1
fi

other up -d app
docker compose up -d loki app worker codex ignored
oneoff=$(docker compose run -d --rm --no-deps app node /fixture/emit.mjs oneoff)
docker compose up -d alloy
docker compose run --rm --no-deps verifier "$LOG_PROJECT"
docker compose kill --signal SIGUSR2 app worker codex
docker compose run --rm --no-deps verifier "$LOG_PROJECT" live
# Reuse the reader volume and give the replacement worker a new container ID.
docker compose stop alloy
docker compose up -d --force-recreate worker
docker compose up -d --force-recreate alloy
docker compose run --rm --no-deps verifier "$LOG_PROJECT" replaced
