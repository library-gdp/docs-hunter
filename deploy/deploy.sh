#!/usr/bin/env bash
set -euo pipefail
umask 077
root=${RELEASE_ROOT:-/srv/docs-hunter}
cd "$root"
exec 9>deploy.lock
flock -n 9
previous=$(readlink -f current || true)
case ${RECOVERY:?} in
  bootstrap) [[ ! -e current && ! -L current ]] ;;
  compatible)
    [[ -L current && -f "$previous/images.env" ]]
    # Recovery uses the same production.env as the candidate.
    if ! grep -Fq '${CODEX_HOME:' "$previous/compose.yaml"; then
      echo 'Previous Compose lacks the server Codex login mount. Manual cutover required. See deploy/README.md.' >&2
      exit 1
    fi
    ;;
  *) echo 'Schema compatibility unverified. Stop for manual recovery planning.' >&2; exit 1 ;;
esac

candidate=$(mktemp -d "$root/release.XXXXXXXX")
cp "$OLDPWD"/deploy/{images.env,compose.yaml,smoke.mjs} "$candidate/"
# Image names in the agent environment would override the pinned release.
unset WEB_IMAGE AUTH_IMAGE WORKER_IMAGE MCP_IMAGE CODEX_BIN CODEX_HOME CODEX_UID CODEX_GID
for service in AUTH MCP WEB WORKER; do
  grep -Eq "^${service}_IMAGE=[a-z0-9.:/_-]+@sha256:[0-9a-f]{64}$" "$candidate/images.env"
done
[[ $(wc -l < "$candidate/images.env") == 5 ]]
[[ -s production.env && ( $RECOVERY == bootstrap || -s smoke.env ) ]]
compose() {
  local release=$1
  shift
  docker compose -p docs-hunter -f "$release/compose.yaml" --env-file "$root/production.env" \
    --env-file "$release/images.env" "$@"
}
apps=(auth mcp web worker)
activate() {
  compose "$1" up -d --no-deps --pull never --wait --wait-timeout 120 "${apps[@]}"
}
recover() {
  trap - EXIT
  echo "Deployment failed ($candidate)." >&2
  if [[ $RECOVERY == compatible ]]; then
    echo "Restoring $previous" >&2
    activate "$previous" || echo 'Recovery failed. Operator intervention required.' >&2
  else
    compose "$candidate" stop "${apps[@]}" || true
  fi
  exit 1
}

if [[ $RECOVERY == compatible ]]; then
  compose "$previous" pull "${apps[@]}"
fi
compose "$candidate" pull db migrate "${apps[@]}"
compose "$candidate" up -d --no-recreate --wait --wait-timeout 120 db
compose "$candidate" run --rm --no-deps --pull never migrate
trap recover EXIT
activate "$candidate"
if [[ $RECOVERY == bootstrap && ! -s smoke.env ]]; then
  echo "Provision the smoke account and install $root/smoke.env within 15 minutes."
  timeout 900 bash -c 'until [[ -s smoke.env ]]; do sleep 5; done'
fi
timeout 480 node --env-file=smoke.env "$candidate/smoke.mjs"
ln -s "$candidate" "$candidate/active"
mv -Tf "$candidate/active" current
trap - EXIT
echo "Active release $candidate"
