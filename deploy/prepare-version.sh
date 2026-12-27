#!/usr/bin/env bash
# Create the commit locally so the tested images can carry its exact SHA.
set -euo pipefail
node deploy/version.mjs "${IMAGE_TAG:?}"
if [[ $IMAGE_TAG != *-SNAPSHOT ]]; then
  # Remember versions even after a later release or registry cleanup.
  # After validation only dots need escaping in the version regex.
  pattern='"version"[[:space:]]*:[[:space:]]*"'${IMAGE_TAG//./[.]}'"'
  previous=$(git log --first-parent -1 --format=%H -G"$pattern" -- package.json)
  if [[ -n $previous ]]; then
    echo "Version $IMAGE_TAG already used in main history ($previous)" >&2
    exit 1
  fi
fi

node deploy/version.mjs "$IMAGE_TAG" --set
manifests=(package.json apps/*/package.json packages/*/package.json)
if ! git diff --quiet -- "${manifests[@]}"; then
  git -c user.name='github-actions[bot]' \
      -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
      commit --only -m "chore: set version $IMAGE_TAG" -- "${manifests[@]}"
fi
