#!/usr/bin/env bash
# Run under the release lock. Only the pinned images.env goes to stdout.
set -euo pipefail
repository=${1:?}
revision=${2:?}
ci_release=${3:-}
previous=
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
  labels=$(bash "$(dirname "$0")/image-labels.sh" "$repo@$digest")
  IFS=: read -r version commit _ <<< "$labels"
  if [[ $commit != "$revision" ]]; then
    echo "Expected a CI image of $revision, got $repo: $labels" >&2
    exit 1
  fi
  if [[ -n $previous && $previous != "$labels" ]]; then
    echo "Mismatched latest images: app=$previous codex=$labels" >&2
    exit 1
  fi
  if [[ -n $ci_release && $labels != "$ci_release" ]]; then
    echo "Expected $ci_release, got $repo: $labels" >&2
    exit 1
  fi
  previous=$labels
  images+=("$repo@$digest")
  echo "$repo@$digest ($labels)" >&2
done
printf '# %s\nAPP_IMAGE=%s\nCODEX_IMAGE=%s\n' "$version" "${images[@]}"
