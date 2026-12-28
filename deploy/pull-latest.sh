#!/usr/bin/env bash
# Run under the release lock. Only the pinned images.env goes to stdout.
set -euo pipefail
repository=${1:?}
revision=${2:?}
shift 2
[[ $# == 0 || $# == 2 ]] || exit 1
pull() {
  echo "Pulling $1" >&2
  # A failed credential helper can include its output in the Docker error.
  docker pull "$1" 2>/dev/null || { echo "Unable to pull $1" >&2; return 1; }
}
previous=
images=()
for image in app codex; do
  repo="$repository-$image"
  if (( $# )); then
    digest=$1
    shift
    [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || exit 1
    # The timer never resolves latest again, including after a cache eviction.
    if ! docker image inspect --format '{{.Id}}' "$repo@$digest" >/dev/null 2>&1; then
      pull "$repo@$digest" >/dev/null
    fi
  else
    digest=$(pull "$repo:latest" | awk '$1 == "Digest:" {print $2}')
    if [[ ! $digest =~ ^sha256:[0-9a-f]{64}$ ]]; then
      echo "Missing digest for $repo:latest" >&2
      exit 1
    fi
  fi
  # Inspect the pulled digest even if the local latest tag has already moved.
  labels=$(bash "$(dirname "$0")/image-labels.sh" "$repo@$digest")
  IFS=: read -r version commit _ <<< "$labels"
  if [[ $version == *-SNAPSHOT ]]; then
    echo "Refusing SNAPSHOT image: $repo" >&2
    exit 1
  fi
  if [[ $commit != "$revision" ]]; then
    echo "Expected a CI image of $revision, got $repo: $labels" >&2
    exit 1
  fi
  if [[ -n $previous && $previous != "$labels" ]]; then
    echo "Mismatched latest images: app=$previous codex=$labels" >&2
    exit 1
  fi
  previous=$labels
  images+=("$repo@$digest")
  echo "$repo@$digest ($labels)" >&2
done
printf '# %s\nAPP_IMAGE=%s\nCODEX_IMAGE=%s\n' "$version" "${images[@]}"
