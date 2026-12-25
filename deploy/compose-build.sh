#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for service in web auth mcp worker; do
  docker build -f deploy/Dockerfile --network "${BUILD_NETWORK:-default}" --target "$service" \
    --tag "${IMAGE_PREFIX:-docs-hunter}-$service:${IMAGE_TAG:-local}" .
done
