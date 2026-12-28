#!/usr/bin/env bash
# Run under the release lock. Only the pinned images.env goes to stdout.
set -euo pipefail
repository=${1:?}
tag=${2:?}
[[ $tag == latest || $tag == latest-SNAPSHOT ]] || { echo 'Invalid deployment tag' >&2; exit 1; }
previous=
images=()
for image in app codex; do
  repo="$repository-$image"
  echo "Pulling $repo:$tag" >&2
  digest=$(docker pull "$repo:$tag" | awk '$1 == "Digest:" {print $2}')
  if [[ ! $digest =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Missing digest for $repo:$tag" >&2
    exit 1
  fi
  # Inspect the pulled digest even if the local tag has already moved.
  labels=$(bash "$(dirname "$0")/image-labels.sh" "$repo@$digest")
  version=${labels%%:*}
  if [[ $tag == latest && $version == *-SNAPSHOT ]]; then
    echo "Refusing SNAPSHOT image on $repo:latest" >&2
    exit 1
  fi
  if [[ -n $previous && $previous != "$labels" ]]; then
    echo "Mismatched $tag images: app=$previous codex=$labels" >&2
    exit 1
  fi
  previous=$labels
  images+=("$repo@$digest")
  echo "$repo@$digest ($labels)" >&2
done
printf '# %s\nAPP_IMAGE=%s\nCODEX_IMAGE=%s\n' "$version" "${images[@]}"
