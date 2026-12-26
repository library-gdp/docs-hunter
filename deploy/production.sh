#!/usr/bin/env bash
set -euo pipefail
: "${PROD_HOST:?}" "${PROD_PORT:?}" "${PROD_USER:?}" "${PROD_KEY:?}" "${PROD_KNOWN_HOSTS:?}"
if [[ ! $PROD_PORT =~ ^[1-9][0-9]{0,4}$ ]] || (( PROD_PORT > 65535 )); then
  echo 'PROD_PORT must be an integer from 1 to 65535' >&2
  exit 1
fi
# A plain Pipeline checks out a detached HEAD. Compare with the fetched main.
main=$(git rev-parse --verify refs/remotes/origin/main)
[[ $(git rev-parse HEAD) == "$main" ]] || { echo 'Expected origin/main' >&2; exit 1; }
grep -Fxq "# $main-${BUILD_NUMBER:?}" deploy/images.env

# Keep both secrets out of argv and the tar archive.
umask 077
config=$(mktemp -d)
trap 'rm -rf "$config"' EXIT
: "${POSTGRES_HOST:?}" "${POSTGRES_PORT:?}" "${POSTGRES_DB:?}" "${POSTGRES_USER:?}" "${POSTGRES_PASSWORD:?}"
database_url=$(node deploy/database-url.mjs)
unset POSTGRES_USER POSTGRES_PASSWORD
node deploy/production-config.mjs "$config"
# Keep the third SSH header line empty during initial installation.
token=
settings=(production.env docs-hunter.yaml)
case ${BOOTSTRAP:-false} in
  true) recovery=bootstrap ;;
  false)
    recovery=compatible
    token=$SMOKE_TOKEN
    settings+=(smoke.env)
    ;;
  *) exit 1 ;;
esac
unset SMOKE_TOKEN
{
  printf '%s\n' "$recovery" "$database_url" "$token"
  tar -cf - deploy/{images.env,compose.yaml,deploy.sh,smoke.mjs} -C "$config" "${settings[@]}"
} |
  ssh -T -o BatchMode=yes -o IdentitiesOnly=yes -i "$PROD_KEY" \
    -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=\"$PROD_KNOWN_HOSTS\"" \
    -p "$PROD_PORT" -l "$PROD_USER" -- "$PROD_HOST" '
      set -eu
      umask 077
      work=$(mktemp -d)
      cleanup() { rm -rf "$work"; }
      trap cleanup EXIT
      cd "$work"
      IFS= read -r recovery
      IFS= read -r database_url
      IFS= read -r token
      tar -xf -
      printf "%s\n" "$database_url" "$token" | RECOVERY="$recovery" bash deploy/deploy.sh --jenkins
    '
