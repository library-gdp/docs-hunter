#!/bin/sh
set -eu

# This build only writes to Loki on the shared app-services network.
if [ "${LOKI_PUSH_URL:-}" != "http://loki:3100/loki/api/v1/push" ]; then
  echo "Expected LOKI_PUSH_URL=http://loki:3100/loki/api/v1/push" >&2
  exit 1
fi

exec /bin/alloy "$@"
