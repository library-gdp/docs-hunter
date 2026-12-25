#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
docker build -f deploy/Dockerfile --network "${BUILD_NETWORK:-default}" \
  --tag "${IMAGE_PREFIX:-docs-hunter}-app:${IMAGE_TAG:-local}" .
