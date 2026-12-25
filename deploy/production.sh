#!/usr/bin/env bash
set -euo pipefail
: "${PROD_HOST:?}" "${PROD_USER:?}" "${PROD_KEY:?}" "${PROD_KNOWN_HOSTS:?}"
# A plain Pipeline checks out a detached HEAD. Compare with the fetched main.
main=$(git rev-parse --verify refs/remotes/origin/main)
[[ $(git rev-parse HEAD) == "$main" ]] || { echo 'Expected origin/main' >&2; exit 1; }
grep -Fxq "# $main-${BUILD_NUMBER:?}" deploy/images.env

tar -cf - deploy/{images.env,compose.yaml,deploy.sh,smoke.mjs} |
  ssh -T -o BatchMode=yes -o IdentitiesOnly=yes -i "$PROD_KEY" \
    -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=\"$PROD_KNOWN_HOSTS\"" \
    -l "$PROD_USER" -- "$PROD_HOST" '
      set -eu
      umask 077
      work=$(mktemp -d)
      cleanup() { rm -rf "$work"; }
      trap cleanup EXIT
      cd "$work"
      tar -xf -
      RECOVERY=compatible bash deploy/deploy.sh
    '
