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

# Send one URL line before the tar stream. Keep credentials out of argv and files.
: "${POSTGRES_HOST:?}" "${POSTGRES_PORT:?}" "${POSTGRES_DB:?}" "${POSTGRES_USER:?}" "${POSTGRES_PASSWORD:?}"
database_url=$(node deploy/database-url.mjs)
unset POSTGRES_USER POSTGRES_PASSWORD
{
  printf '%s\n' "$database_url"
  tar -cf - deploy/{images.env,compose.yaml,deploy.sh,smoke.mjs}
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
      IFS= read -r database_url
      tar -xf -
      printf "%s\n" "$database_url" | RECOVERY=compatible bash deploy/deploy.sh --database-stdin
    '
