#!/usr/bin/env bash
# Run under the release lock. Only the pinned images.env goes to stdout.
set -euo pipefail
repository=${1:?}
revision=${2:?}
version=
images=()
for image in app codex; do
  repo="$repository-$image"
  echo "Pulling $repo:latest" >&2
  digest=$(docker pull "$repo:latest" | awk '$1 == "Digest:" {print $2}')
  if [[ ! $digest =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Missing digest for $repo:latest" >&2
    exit 1
  fi
  # Inspect the pulled digest even if the local latest tag has already moved.
  tag=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$repo@$digest")
  if [[ ! $tag =~ ^[0-9a-f]{40}-[1-9][0-9]*-[1-9][0-9]*$ || ${tag%%-*} != "$revision" ]]; then
    echo "Expected a CI image of $revision, got $repo: $tag" >&2
    exit 1
  fi
  if [[ -n $version && $version != "$tag" ]]; then
    echo "Mismatched latest images: app=$version codex=$tag" >&2
    exit 1
  fi
  version=$tag
  images+=("$repo@$digest")
  echo "$repo@$digest ($tag)" >&2
done
printf '# %s\nAPP_IMAGE=%s\nCODEX_IMAGE=%s\n' "$version" "${images[@]}"
