#!/bin/sh
set -eu
: "${REGISTRY_USER:?}" "${REGISTRY_PASSWORD:?}" "${IMAGE_PREFIX:?}" "${IMAGE_TAG:?}"
: "${CONTAINER_REGISTRY:?}" "${CONTAINER_REPOSITORY:?}"
matches() {
  [ "$(printf '%s' "$1" | wc -l)" -eq 0 ] && printf '%s\n' "$1" | grep -Eq "$2"
}
matches "$CONTAINER_REGISTRY" '^[a-z0-9][a-z0-9.-]*(:[0-9]+)?$'
matches "$CONTAINER_REPOSITORY" '^[a-z0-9][a-z0-9._/-]*$'
node deploy/version.mjs "$IMAGE_TAG"
case ${1:-} in
  ''|--check) ;;
  *) exit 1 ;;
esac
case "$IMAGE_TAG" in
  *-SNAPSHOT) snapshot=true ;;
  *) snapshot=false ;;
esac
if [ "$snapshot" = true ] && [ "${1:-}" = --check ]; then exit 0; fi
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
export DOCKER_CONFIG=$temp
printf '%s\n' "$REGISTRY_PASSWORD" | docker login "$CONTAINER_REGISTRY" -u "$REGISTRY_USER" --password-stdin
unset REGISTRY_PASSWORD
# Check both repositories before building and again before the first push.
if [ "$snapshot" = false ]; then
  for image in app codex; do
    ref="$CONTAINER_REGISTRY/$CONTAINER_REPOSITORY-$image:$IMAGE_TAG"
    if docker buildx imagetools inspect --raw "$ref" > /dev/null 2>"$temp/inspect"; then
      echo "Version already published: $ref" >&2
      exit 1
    fi
    # Authentication, network and registry errors must not count as absence.
    if [ "$(cat "$temp/inspect")" != "ERROR: $ref: not found" ]; then
      cat "$temp/inspect" >&2
      exit 1
    fi
  done
fi
if [ "${1:-}" = --check ]; then exit 0; fi
printf '# %s\n' "$IMAGE_TAG" > "$temp/images.env"
for image in app codex; do
  key=$(printf '%s' "$image" | tr 'a-z' 'A-Z')
  repo="$CONTAINER_REGISTRY/$CONTAINER_REPOSITORY-$image"
  docker tag "$IMAGE_PREFIX-$image:$IMAGE_TAG" "$repo:$IMAGE_TAG"
  docker push "$repo:$IMAGE_TAG" > "$temp/push"
  cat "$temp/push"
  digest=$(awk '/ digest: sha256:/ {print $3}' "$temp/push")
  matches "$digest" '^sha256:[0-9a-f]{64}$' || { echo "missing digest for $repo" >&2; exit 1; }
  printf '%s_IMAGE=%s@%s\n' "$key" "$repo" "$digest" >> "$temp/images.env"
done
# Advance the shared tags only after both versioned images have verified digests.
for tag in latest-SNAPSHOT latest; do
  if [ "$tag" = latest ] && [ "$snapshot" = true ]; then continue; fi
  for image in app codex; do
    repo="$CONTAINER_REGISTRY/$CONTAINER_REPOSITORY-$image"
    docker tag "$repo:$IMAGE_TAG" "$repo:$tag"
    docker push "$repo:$tag"
  done
done
mv "$temp/images.env" deploy/images.env
