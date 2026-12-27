#!/usr/bin/env bash
# Sourced by deploy.sh under deploy.lock, only for a Jenkins DB-to-volume cutover.
volume_check() {
  compose "$candidate" run --rm --no-deps --pull never -T --user node app \
    node packages/data/src/volume-check.mjs "$1"
}

volume_failed() {
  trap - EXIT
  if [[ $migration_started == false ]]; then
    echo "Migration not started. Restoring $previous" >&2
    activate "$previous" || echo 'Recovery failed. Operator intervention required.' >&2
  else
    if [[ $activating == true ]]; then
      compose "$candidate" stop || echo 'Check running containers before recovery.' >&2
    fi
    echo "Keep traffic blocked. Check DB and volume before recovery. Release: $candidate" >&2
  fi
  exit 1
}

prepare_volume() {
  # Make sure Jenkins is migrating the database used by the running app.
  printf '%s' "$database_url" | compose "$previous" exec -T app node -e '
    const expected = new URL(require("node:fs").readFileSync(0, "utf8"))
    const actual = new URL(process.env.DATABASE_URL)
    if (expected.host !== actual.host || expected.pathname !== actual.pathname)
      throw Error("Jenkins and running app point to different databases")
  '
  volume_check preflight
  migration_started=false
  trap volume_failed EXIT
  compose "$previous" stop
  # Re-check idle state and space after stopping all writers.
  before=$(volume_check before)
  [[ $before =~ ^[0-9a-f]{64}$ ]]
  migration_started=true
}

verify_volume() {
  local after
  after=$(volume_check after)
  [[ $after == "$before" ]] || { echo 'Document volume content mismatch' >&2; exit 1; }
  echo 'Verified all document versions and rendered HTML'
}
