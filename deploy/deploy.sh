#!/usr/bin/env bash
set -euo pipefail
umask 077
# Jenkins supplies the same connection to both releases during cutover.
database_url=
smoke_file=smoke.env
if [[ ${1:-} == --jenkins ]]; then
  smoke_file=$PWD/smoke.env
  IFS= read -r database_url
  IFS= read -r payload
  [[ $database_url == postgresql://?* ]]
  case "${RECOVERY:?}:$2" in
    bootstrap:false) [[ -n $payload ]] ;;
    compatible:true) [[ -n $payload && -s $smoke_file ]] ;;
    compatible:false) [[ -z $payload ]] ;;
    *) echo "Invalid Jenkins deployment mode" >&2; exit 1 ;;
  esac
elif [[ ${1:-} == --database-stdin ]]; then
  IFS= read -r database_url
  [[ $database_url == postgresql://?* ]]
fi
root=${RELEASE_ROOT:-/srv/docs-hunter}
cd "$root"
exec 9>deploy.lock
flock -n 9
previous=$(readlink -f current || true)
case ${RECOVERY:?} in
  bootstrap) [[ ! -e current && ! -L current ]] ;;
  compatible)
    [[ -L current && -f "$previous/images.env" ]]
    if ! grep -Fq '${APP_IMAGE:' "$previous/compose.yaml"; then
      echo 'Previous Compose uses separate services. Manual cutover required. See deploy/README.md.' >&2
      exit 1
    fi
    if ! grep -Fq '${DATABASE_URL:' "$previous/compose.yaml"; then
      echo 'Previous Compose manages PostgreSQL. Manual cutover required. See deploy/README.md.' >&2
      exit 1
    fi
    ;;
  *) echo 'Schema compatibility unverified. Stop for manual recovery planning.' >&2; exit 1 ;;
esac

candidate=$(mktemp -d "$root/release.XXXXXXXX")
cp "$OLDPWD"/deploy/{images.env,compose.yaml,smoke.mjs} "$candidate/"
# Database and image settings in the agent environment would override the pinned release.
unset CONFIG_FILE SMOKE_TOKEN SMOKE_PROJECT SMOKE_MCP_URL DATABASE_URL APP_IMAGE CODEX_IMAGE CODEX_BIN CODEX_HOME CODEX_UID CODEX_GID
grep -Eq '^APP_IMAGE=[a-z0-9.:/_-]+@sha256:[0-9a-f]{64}$' "$candidate/images.env"
grep -Eq '^CODEX_IMAGE=[a-z0-9.:/_-]+@sha256:[0-9a-f]{64}$' "$candidate/images.env"
[[ $(wc -l < "$candidate/images.env") == 3 ]]
if [[ ${1:-} == --jenkins ]]; then
  cp "$OLDPWD"/{production.env,docs-hunter.yaml} "$candidate/"
  # The bind-mounted YAML must be readable by the unprivileged container user.
  chmod 644 "$candidate/docs-hunter.yaml"
else
  [[ -s production.env && ( $RECOVERY == bootstrap || -s smoke.env ) ]]
fi
compose() {
  local release=$1
  shift
  local settings="$root/production.env"
  local defaults=()
  if [[ -f $release/production.env || -f $release/docs-hunter.yaml ]]; then
    # Manual recovery still needs the operator's DATABASE_URL.
    if [[ -z $database_url ]]; then
      defaults=(--env-file "$root/production.env")
    fi
    settings="$release/production.env"
    local -x CONFIG_FILE="$release/docs-hunter.yaml"
    [[ -s $settings && -s $CONFIG_FILE ]] || return 1
  fi
  if [[ -n $database_url ]]; then
    local -x DATABASE_URL="$database_url"
  fi
  docker compose -p docs-hunter -f "$release/compose.yaml" "${defaults[@]}" --env-file "$settings" \
    --env-file "$release/images.env" "$@"
}
split_release() {
  grep -Fq '${CODEX_IMAGE:' "$1/compose.yaml"
}
activate() {
  local release=$1
  local up=(up -d --no-deps --pull never --wait --wait-timeout 120)
  if split_release "$release"; then
    compose "$release" "${up[@]}" codex || return 1
    compose "$release" "${up[@]}" app worker
  else
    compose "$release" "${up[@]}" app
  fi
}
idle() {
  # The operator blocks incoming writes during cutover. Check again after stop
  # to catch a claim racing the first check in the old PID namespace.
  compose "$candidate" run --rm --no-deps --pull never -T -w /srv/packages/data app node --input-type=module <<'JS'
import pg from 'pg'
const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
await client.connect()
try {
  const { rows } = await client.query(`
    SELECT EXISTS (SELECT FROM jobs WHERE status='rendering')
        OR EXISTS (SELECT FROM render_attempts WHERE cleanup_at IS NOT NULL) AS busy
  `)
  if (rows[0].busy) process.exitCode = 1
} finally {
  await client.end()
}
JS
}
recover() {
  trap - EXIT
  echo "Deployment failed ($candidate)." >&2
  compose "$candidate" stop worker
  compose "$candidate" stop codex
  if [[ $RECOVERY == compatible ]]; then
    echo "Restoring $previous" >&2
    activate "$previous" || echo 'Recovery failed. Operator intervention required.' >&2
  else
    compose "$candidate" stop app
  fi
  exit 1
}

if [[ $RECOVERY == compatible ]]; then
  if split_release "$previous"; then
    compose "$previous" pull app codex
  else
    compose "$previous" pull app
  fi
fi
compose "$candidate" pull app codex
compose "$candidate" run --rm --no-deps --pull never --user node app pnpm migrate
if [[ $RECOVERY == compatible ]]; then
  idle || { echo 'Drain active jobs and pending cleanup first.' >&2; exit 1; }
  if split_release "$previous"; then
    compose "$previous" stop worker
  else
    compose "$previous" stop app
  fi
  if ! idle; then
    activate "$previous"
    exit 1
  fi
fi
trap recover EXIT
activate "$candidate"
if [[ ${1:-} == --jenkins ]]; then
  if [[ $RECOVERY == bootstrap ]]; then
    printf '%s\n' "$payload" | compose "$candidate" exec -T -w /srv/apps/mcp app node --import tsx src/bootstrap.ts
    echo "Initial account and project ready. Skipping production smoke test."
  elif [[ $2 == true ]]; then
    SMOKE_TOKEN="$payload" timeout 480 node --env-file="$smoke_file" "$candidate/smoke.mjs"
  else
    echo "Skipping production smoke test (SMOKE_TEST=false)."
  fi
else
  if [[ $RECOVERY == bootstrap && ! -s smoke.env ]]; then
    echo "Provision the smoke account and install $root/smoke.env within 15 minutes."
    timeout 900 bash -c 'until [[ -s smoke.env ]]; do sleep 5; done'
  fi
  timeout 480 node --env-file=smoke.env "$candidate/smoke.mjs"
fi
ln -s "$candidate" "$candidate/active"
mv -Tf "$candidate/active" current
trap - EXIT
echo "Active release $candidate"
