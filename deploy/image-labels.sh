#!/usr/bin/env bash
# Print the validated version:revision:build tuple for one CI image.
set -euo pipefail
format='{{index .Config.Labels "org.opencontainers.image.version"}}'
format+=':{{index .Config.Labels "org.opencontainers.image.revision"}}'
format+=':{{index .Config.Labels "io.github.library-gdp.docs-hunter.build"}}'
labels=$(docker image inspect --format "$format" "${1:?}")
if [[ ! $labels =~ ^([^:]+):[0-9a-f]{40}:[1-9][0-9]*-[1-9][0-9]*$ ]]; then
  echo "Invalid CI image labels for $1" >&2
  exit 1
fi
node "$(dirname "$0")/version.mjs" "${BASH_REMATCH[1]}"
printf '%s\n' "$labels"
