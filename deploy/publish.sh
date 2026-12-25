#!/usr/bin/env bash
set -euo pipefail
: "${REGISTRY_USER:?}" "${REGISTRY_PASSWORD:?}" "${IMAGE_PREFIX:?}" "${IMAGE_TAG:?}"
: "${CONTAINER_REGISTRY:?}" "${CONTAINER_REPOSITORY:?}"
[[ $CONTAINER_REGISTRY =~ ^[a-z0-9][a-z0-9.-]*(:[0-9]+)?$ ]]
[[ $CONTAINER_REPOSITORY =~ ^[a-z0-9][a-z0-9._/-]*$ ]]
[[ $IMAGE_TAG =~ ^[a-f0-9]{40}-[0-9]+$ ]]
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
export DOCKER_CONFIG=$temp
docker login "$CONTAINER_REGISTRY" -u "$REGISTRY_USER" --password-stdin <<<"$REGISTRY_PASSWORD"
unset REGISTRY_PASSWORD
printf '# %s\n' "$IMAGE_TAG" > "$temp/images.env"
for service in auth mcp web worker; do
  repo="$CONTAINER_REGISTRY/$CONTAINER_REPOSITORY-$service"
  docker tag "$IMAGE_PREFIX-$service:$IMAGE_TAG" "$repo:$IMAGE_TAG"
  docker push "$repo:$IMAGE_TAG" | tee "$temp/push"
  digest=$(awk '/ digest: sha256:/ {print $3}' "$temp/push")
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "missing digest for $repo" >&2; exit 1; }
  printf '%s_IMAGE=%s@%s\n' "${service^^}" "$repo" "$digest" >> "$temp/images.env"
done
mv "$temp/images.env" deploy/images.env
