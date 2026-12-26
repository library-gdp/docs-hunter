#!/bin/sh
# Keep the SDK's PID, stdin and argv boundaries for cancellation and recovery.
set -eu
[ "$1" = exec ] || exit 1
shift
if [ -z "${HUNTER_SESSION:-}" ]; then
  set -- --no-subagents "$@"
fi
exec "$HUNTER_CODEX" exec --ephemeral --ignore-user-config --no-read-memories "$@"
