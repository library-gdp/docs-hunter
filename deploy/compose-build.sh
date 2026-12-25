#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
for image in codex app; do
  docker build -f deploy/Dockerfile --network "${BUILD_NETWORK:-default}" --target "$image" \
    --tag "${IMAGE_PREFIX:-docs-hunter}-$image:${IMAGE_TAG:-local}" .
done
