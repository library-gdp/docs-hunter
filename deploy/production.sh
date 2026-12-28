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
registry=${CONTAINER_REGISTRY:-docker.io}
[[ $registry =~ ^[a-z0-9][a-z0-9.-]*(:[0-9]+)?$ ]] || { echo 'Invalid CONTAINER_REGISTRY' >&2; exit 1; }
[[ ${CONTAINER_REPOSITORY:?} =~ ^[a-z0-9][a-z0-9._/-]*$ ]] || { echo 'Invalid CONTAINER_REPOSITORY' >&2; exit 1; }

# Keep secrets out of argv and the tar archive.
umask 077
remote() {
  ssh -T -o BatchMode=yes -o IdentitiesOnly=yes -i "$PROD_KEY" \
    -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=\"$PROD_KNOWN_HOSTS\"" \
    -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=2 \
    -p "$PROD_PORT" -l "$PROD_USER" -- "$PROD_HOST" '
      set -eu
      umask 077
      work=$(mktemp -d)
      cleanup() { rm -rf "$work"; }
      trap cleanup EXIT
      cd "$work"
      IFS= read -r repository
      IFS= read -r revision
      IFS= read -r recovery
      if [ "$recovery" = poll ]; then
        tar -xf -
        RECOVERY=compatible bash deploy/deploy.sh --poll false "$repository" "$revision"
      else
        IFS= read -r selection
        IFS= read -r smoke_test
        IFS= read -r database_url
        IFS= read -r payload
        tar -xf -
        printf "%s\n" "$database_url" "$payload" | RECOVERY="$recovery" bash deploy/deploy.sh --jenkins "$smoke_test" "$repository" "$revision" "$selection"
      fi
    '
}

scripts=(deploy/{deploy.sh,pull-latest.sh,image-labels.sh,version.mjs})
selection=
check_selection() {
  [[ $selection =~ ^[0-9]+:[0-9]+(\ sha256:[0-9a-f]{64}){2}$ ]] || { echo 'Invalid image selection' >&2; exit 1; }
}
case ${1:-} in
  --poll)
    selection=$({
      printf '%s\n' "$registry/$CONTAINER_REPOSITORY" "$main" poll
      tar -cf - "${scripts[@]}" deploy/docker-hub.mjs
    } | remote)
    if [[ -n $selection ]]; then
      check_selection
      printf '%s\n' "$selection"
    fi
    exit 0 ;;
  --auto)
    selection=${2:?Expected verified image selection}
    check_selection
    BOOTSTRAP=false MIGRATE_DOCUMENT_VOLUME=false SMOKE_TEST=false ;;
  '') ;;
  *) exit 1 ;;
esac

config=$(mktemp -d)
trap 'rm -rf "$config"' EXIT
: "${POSTGRES_HOST:?}" "${POSTGRES_PORT:?}" "${POSTGRES_DB:?}" "${POSTGRES_USER:?}" "${POSTGRES_PASSWORD:?}"
database_url=$(node deploy/database-url.mjs)
unset POSTGRES_USER POSTGRES_PASSWORD
case ${MIGRATE_DOCUMENT_VOLUME:-false} in
  false) recovery=compatible ;;
  true)
    [[ ${BOOTSTRAP:-false} == false ]] || { echo 'Cannot migrate during BOOTSTRAP' >&2; exit 1; }
    recovery=volume ;;
  *) echo 'Invalid MIGRATE_DOCUMENT_VOLUME' >&2; exit 1 ;;
esac
export SMOKE_TEST=${SMOKE_TEST:-false}
if [[ ${BOOTSTRAP:-false} == true ]]; then SMOKE_TEST=false; fi
[[ $SMOKE_TEST == true || $SMOKE_TEST == false ]] || { echo "Invalid SMOKE_TEST" >&2; exit 1; }
node deploy/production-config.mjs "$config"
payload=
settings=(production.env docs-hunter.yaml)
case ${BOOTSTRAP:-false} in
  true)
    recovery=bootstrap
    payload=$(node --input-type=module <<'JS'
const { AUTH_USERNAME: username, AUTH_PASSWORD: password, BOOTSTRAP_PROJECT: project = 'docs-hunter' } = process.env
if (!username?.trim() || /[\r\n]/.test(username)) throw Error('Invalid AUTH_USERNAME')
if (!password || /[\r\n]/.test(password)) throw Error('Invalid AUTH_PASSWORD')
if (!project.trim() || /[/\\\r\n]/.test(project)) throw Error('Invalid BOOTSTRAP_PROJECT')
console.log(JSON.stringify({ username, password, project }))
JS
    )
    ;;
  false)
    if [[ $SMOKE_TEST == true ]]; then
      payload=$SMOKE_TOKEN
      settings+=(smoke.env)
    fi
    ;;
  *) exit 1 ;;
esac
unset SMOKE_TOKEN AUTH_USERNAME AUTH_PASSWORD
{
  printf '%s\n' "$registry/$CONTAINER_REPOSITORY" "$main" "$recovery" "$selection" "$SMOKE_TEST" "$database_url" "$payload"
  tar -cf - "${scripts[@]}" deploy/{compose.yaml,volume.sh,smoke.mjs} -C "$config" "${settings[@]}"
} | remote
