#!/bin/sh
set -eu

# Apply the same checks on validation and every restart. Never print credentials.
if ! awk 'BEGIN {
    url = ENVIRON["LOKI_PUSH_URL"]
    exit !(url ~ /^https:\/\/[A-Za-z0-9.-]+(:[0-9]+)?\/loki\/api\/v1\/push$/)
  }'; then
  echo "Expected LOKI_PUSH_URL=https://host[:port]/loki/api/v1/push" >&2
  exit 1
fi
if ! awk 'NR != 1 || /^[[:space:]]*$/ { exit 1 } END { if (NR != 1) exit 1 }' /run/secrets/push-password; then
  echo "Expected a single non-empty line in secrets/push-password" >&2
  exit 1
fi

exec /bin/alloy "$@"
