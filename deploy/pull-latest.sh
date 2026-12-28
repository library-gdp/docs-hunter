#!/usr/bin/env bash
# Run under the release lock. Only the pinned images.env goes to stdout.
set -euo pipefail
repository=${1:?}
tag=${2:?}
[[ $tag == latest || $tag == latest-SNAPSHOT ]] || { echo 'Invalid deployment tag' >&2; exit 1; }
images=()
for image in app codex; do
  repo="$repository-$image"
  echo "Pulling $repo:$tag" >&2
  digest=$(docker pull "$repo:$tag" | awk '$1 == "Digest:" {print $2}')
  if [[ ! $digest =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Missing digest for $repo:$tag" >&2
    exit 1
  fi
  images+=("$repo@$digest")
  echo "$repo@$digest" >&2
done
printf '# %s\nAPP_IMAGE=%s\nCODEX_IMAGE=%s\n' "$tag" "${images[@]}"
