#!/usr/bin/env bash
# Integration test on a trusted Docker host. Copy only public configuration.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp compose.yaml config.alloy entrypoint.sh validate.sh "$work/"
mkdir "$work"/{test,tls,secrets}
cp test/*.mjs test/compose.yaml ../../packages/data/src/log.ts "$work/test/"
cd "$work"
export COMPOSE_PROJECT_NAME="hunter-alloy-test-$(openssl rand -hex 6)"
export COMPOSE_FILE="$PWD/compose.yaml:$PWD/test/compose.yaml" COMPOSE_DISABLE_ENV_FILE=1
export LOG_PROJECT="$COMPOSE_PROJECT_NAME" LOG_ENVIRONMENT=test LOG_HOST=test-host
export LOKI_PUSH_URL=https://proxy/loki/api/v1/push PUSH_USER=writer
other() { docker compose -p "$COMPOSE_PROJECT_NAME-other" "$@"; }
cleanup() {
  if [[ $? != 0 ]]; then docker compose logs --tail=30 alloy proxy loki >&2 || true; fi
  other down -v --remove-orphans || true
  docker compose down -v --remove-orphans || true
  rm -rf "$work"
}
trap cleanup EXIT

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=proxy -addext subjectAltName=DNS:proxy \
  -keyout tls/key -out tls/ca.crt 2>/dev/null
printf '%s\n' test-password > secrets/push-password
bash validate.sh
printf '%s\n' line-two >> secrets/push-password
if bash validate.sh >/dev/null 2>&1; then
  echo 'Accepted multi-line password' >&2
  exit 1
fi
printf '%s\n' test-password > secrets/push-password
if LOKI_PUSH_URL=http://proxy/loki/api/v1/push bash validate.sh >/dev/null 2>&1; then
  echo 'Accepted plaintext push URL' >&2
  exit 1
fi
if LOG_HOST='' docker compose config --quiet >/dev/null 2>&1; then
  echo 'Accepted empty host' >&2
  exit 1
fi

other up -d app
docker compose up -d loki proxy app worker codex ignored
docker compose run -d --rm --no-deps app node /fixture/emit.mjs oneoff
docker compose up -d alloy
docker compose exec -T proxy node /fixture/verify.mjs "$LOG_PROJECT"
# Reuse the reader volume and give the replacement worker a new container ID.
docker compose up -d --force-recreate alloy
docker compose up -d --force-recreate worker
docker compose exec -T proxy node /fixture/verify.mjs "$LOG_PROJECT" replaced
