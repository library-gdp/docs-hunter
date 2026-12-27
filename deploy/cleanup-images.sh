#!/bin/sh
# Optional manual cleanup for a dedicated build host, including legacy Jenkins tags.
set -eu
: "${CONTAINER_REGISTRY:?}" "${CONTAINER_REPOSITORY:?}"
repo="$CONTAINER_REGISTRY/$CONTAINER_REPOSITORY"
# Docker lists Docker Hub repositories without the default registry.
repo=${repo#docker.io/}

images=$(docker image ls --no-trunc --format '{{.Repository}} {{.Tag}} {{.ID}}')
containers=$(docker container ls -aq)
used=
if [ -n "$containers" ]; then
  # Include stopped containers and resolve digest references to image IDs.
  used=$(docker container inspect --format '{{.Image}}' $containers)
fi

status=0
while read -r name tag id; do
  case "$name" in
    docs-hunter-ci-app|docs-hunter-ci-codex|"$repo-app"|"$repo-codex") ;;
    *) continue ;;
  esac
  if printf '%s\n' "$used" | grep -Fxq "$id"; then continue; fi
  if ! printf '%s\n' "$tag" | grep -Eq '^[a-f0-9]{40}-[0-9]+(-[0-9]+)?$'; then
    # A manually applied version tag alone does not identify a CI build.
    labels=$(bash "$(dirname "$0")/image-labels.sh" "$id" 2>/dev/null) || continue
    [ "${labels%%:*}" = "$tag" ] || continue
  fi
  docker image rm "$name:$tag" </dev/null || status=1
done <<EOF
$images
EOF
exit "$status"
