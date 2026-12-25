#!/bin/sh
set -eu
: "${REGISTRY_USER:?}" "${REGISTRY_PASSWORD:?}" "${IMAGE_PREFIX:?}" "${IMAGE_TAG:?}"
: "${CONTAINER_REGISTRY:?}" "${CONTAINER_REPOSITORY:?}"
matches() {
  [ "$(printf '%s' "$1" | wc -l)" -eq 0 ] && printf '%s\n' "$1" | grep -Eq "$2"
}
matches "$CONTAINER_REGISTRY" '^[a-z0-9][a-z0-9.-]*(:[0-9]+)?$'
matches "$CONTAINER_REPOSITORY" '^[a-z0-9][a-z0-9._/-]*$'
matches "$IMAGE_TAG" '^[a-f0-9]{40}-[0-9]+$'
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
export DOCKER_CONFIG=$temp
printf '%s\n' "$REGISTRY_PASSWORD" | docker login "$CONTAINER_REGISTRY" -u "$REGISTRY_USER" --password-stdin
unset REGISTRY_PASSWORD
printf '# %s\n' "$IMAGE_TAG" > "$temp/images.env"
repo="$CONTAINER_REGISTRY/$CONTAINER_REPOSITORY-app"
docker tag "$IMAGE_PREFIX-app:$IMAGE_TAG" "$repo:$IMAGE_TAG"
docker push "$repo:$IMAGE_TAG" > "$temp/push"
cat "$temp/push"
digest=$(awk '/ digest: sha256:/ {print $3}' "$temp/push")
matches "$digest" '^sha256:[0-9a-f]{64}$' || { echo "missing digest for $repo" >&2; exit 1; }
printf 'APP_IMAGE=%s@%s\n' "$repo" "$digest" >> "$temp/images.env"
mv "$temp/images.env" deploy/images.env
