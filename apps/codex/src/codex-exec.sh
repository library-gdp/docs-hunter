#!/bin/sh
# Keep the SDK's PID, stdin and argv boundaries for cancellation and recovery.
set -eu
[ "$1" = exec ] || exit 1
shift
exec "$HUNTER_CODEX" exec --no-subagents --ephemeral --ignore-user-config --no-read-memories "$@"
