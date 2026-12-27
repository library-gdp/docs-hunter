#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
for image in codex app; do
  docker build -f deploy/Dockerfile --network "${BUILD_NETWORK:-default}" --target "$image" \
    --label "org.opencontainers.image.version=${IMAGE_TAG:-local}" \
    --label "org.opencontainers.image.revision=${IMAGE_REVISION:-local}" \
    --label "io.github.library-gdp.docs-hunter.build=${IMAGE_BUILD:-local}" \
    --tag "${IMAGE_PREFIX:-docs-hunter}-$image:${IMAGE_TAG:-local}" .
done
