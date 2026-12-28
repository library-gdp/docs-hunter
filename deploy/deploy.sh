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
    compatible:true|volume:true) [[ -n $payload && -s $smoke_file ]] ;;
    compatible:false|volume:false) [[ -z $payload ]] ;;
    *) echo "Invalid Jenkins deployment mode" >&2; exit 1 ;;
  esac
elif [[ ${1:-} == --database-stdin ]]; then
  IFS= read -r database_url
  [[ $database_url == postgresql://?* ]]
fi
root=${RELEASE_ROOT:-/srv/docs-hunter}
cd "$root"
exec 9>deploy.lock
flock -n 9 || { echo 'Unable to acquire deploy.lock' >&2; exit 1; }
previous=$(readlink -f current || true)
skip() {
  echo "Skipping automatic deployment: $*" >&2
  exit 0
}
selection=${5:-}
automatic=false
if [[ ${1:-} == --poll || -n $selection ]]; then
  automatic=true
  [[ ${RECOVERY:?} == compatible && $2 == false ]] || exit 1
  [[ ! -e auto-deploy.paused ]] || skip 'paused'
  [[ -e current || -L current ]] || skip 'manual BOOTSTRAP required'
fi
case ${RECOVERY:?} in
  bootstrap) [[ ! -e current && ! -L current ]] ;;
  compatible|volume)
    if [[ ! -L current || ! -f "$previous/images.env" ]]; then
      echo 'Expected a current release with images.env. Check the host before deploying.' >&2
      exit 1
    fi
    if ! grep -Fq '${APP_IMAGE:' "$previous/compose.yaml"; then
      echo 'Previous Compose uses separate services. Manual cutover required. See deploy/README.md.' >&2
      exit 1
    fi
    if ! grep -Fq '${DATABASE_URL:' "$previous/compose.yaml"; then
      echo 'Previous Compose manages PostgreSQL. Manual cutover required. See deploy/README.md.' >&2
      exit 1
    fi
    if [[ $RECOVERY == volume ]]; then
      [[ ${1:-} == --jenkins && -s "$previous/compose.yaml" ]] || exit 1
      if grep -Fq 'DOCUMENT_ROOT:' "$previous/compose.yaml"; then
        echo 'Already using a document volume. Disable MIGRATE_DOCUMENT_VOLUME.' >&2
        exit 1
      fi
    elif ! grep -Fq 'DOCUMENT_ROOT:' "$previous/compose.yaml"; then
      echo 'Previous app requires DB body columns. Use MIGRATE_DOCUMENT_VOLUME after blocking writes. See deploy/README.md.' >&2
      exit 1
    fi
    ;;
  *) echo 'Schema compatibility unverified. Stop for manual recovery planning.' >&2; exit 1 ;;
esac

# Never source a release file. Read exactly the two pinned references.
image_pair() {
  local -a lines
  mapfile -t lines < "$1"
  if [[ ${#lines[@]} != 3 || ${lines[0]} != '# '* ||
        ! ${lines[1]} =~ ^APP_IMAGE=[a-z0-9.:/_-]+@sha256:[0-9a-f]{64}$ ||
        ! ${lines[2]} =~ ^CODEX_IMAGE=[a-z0-9.:/_-]+@sha256:[0-9a-f]{64}$ ]]; then
    echo "Invalid pinned images in $1" >&2
    return 1
  fi
  printf '%s %s\n' "${lines[1]##*@}" "${lines[2]##*@}"
}

pins=()
if [[ $automatic == true ]]; then
  running=$(image_pair "$previous/images.env")
  # A manual cutover between the two SSH sessions invalidates this poll.
  base=$(stat -Lc '%d:%i' current)
  if [[ ${1:-} == --poll ]]; then
    pair=$(node "$OLDPWD/deploy/docker-hub.mjs" "$3")
  else
    [[ ${selection%% *} == "$base" ]] || skip 'current changed since poll'
    pair=${selection#* }
  fi
  [[ $pair =~ ^sha256:[0-9a-f]{64}\ sha256:[0-9a-f]{64}$ ]] || exit 1
  [[ $pair != "$running" ]] || skip 'unchanged digests'
  read -r app codex <<< "$pair"
  [[ $app != "${running% *}" && $codex != "${running#* }" ]] || skip 'waiting for both images'
  [[ ! -e "failed.${pair/ /_}" ]] || skip 'previously failed pair, retry manually'
  pins=("$app" "$codex")
fi

if [[ ${1:-} == --jenkins || ${1:-} == --poll ]]; then
  # Both SSH sessions verify the pins under the lock in their own temporary directory.
  bash "$OLDPWD/deploy/pull-latest.sh" "$3" "$4" "${pins[@]}" > "$OLDPWD/deploy/images.env"
fi
pair=$(image_pair "$OLDPWD/deploy/images.env")
if [[ ${1:-} == --poll ]]; then
  printf '%s %s\n' "$base" "$pair"
  exit 0
fi

# A failed or interrupted rollout must not be repeated by the timer. Keep
# separate markers so a different pair can proceed without forgetting this one.
failed="failed.${pair/ /_}"
if [[ $RECOVERY == compatible ]]; then touch "$failed"; fi
candidate=$(mktemp -d "$root/release.XXXXXXXX")
cp "$OLDPWD"/deploy/{compose.yaml,smoke.mjs,images.env} "$candidate/"
# Database and image settings in the agent environment would override the pinned release.
unset CONFIG_FILE SMOKE_TOKEN SMOKE_PROJECT SMOKE_MCP_URL DATABASE_URL APP_IMAGE CODEX_IMAGE CODEX_BIN CODEX_HOME CODEX_UID CODEX_GID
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
requeue() {
  compose "$candidate" run --rm --no-deps --pull never -T -w /srv/apps/worker app node --import tsx src/requeue.ts
}
recover() {
  trap - EXIT
  echo "Deployment failed ($candidate)." >&2
  if [[ $activating == true ]]; then
    compose "$candidate" stop worker
    compose "$candidate" stop codex
    if [[ $RECOVERY == compatible ]]; then
      requeue || echo 'Requeue failed. Check expired leases after recovery.' >&2
    fi
  fi
  if [[ $RECOVERY == compatible ]]; then
    echo "Restoring $previous" >&2
    activate "$previous" || echo 'Recovery failed. Operator intervention required.' >&2
  else
    compose "$candidate" stop app
  fi
  exit 1
}

if [[ $RECOVERY != bootstrap ]]; then
  if split_release "$previous"; then
    compose "$previous" pull app codex
  else
    compose "$previous" pull app
  fi
fi
if [[ ${1:-} != --jenkins ]]; then
  compose "$candidate" pull app codex
fi
activating=false
if [[ $RECOVERY == volume ]]; then
  source "$OLDPWD/deploy/volume.sh"
  prepare_volume
fi
compose "$candidate" run --rm --no-deps --pull never --user node app pnpm migrate
if [[ $RECOVERY == volume ]]; then
  verify_volume
else
  trap recover EXIT
fi
if [[ $RECOVERY == compatible ]]; then
  if split_release "$previous"; then
    compose "$previous" stop worker
    compose "$previous" stop codex
  else
    compose "$previous" stop app
  fi
  requeue
fi
activating=true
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
rm -f "$failed"
echo "Active release $candidate"
