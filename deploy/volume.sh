#!/usr/bin/env bash
# Sourced by deploy.sh under deploy.lock, only for a Jenkins DB-to-volume cutover.
volume_check() {
  compose "$candidate" run --rm --no-deps --pull never -T --user node app \
    node packages/data/src/volume-check.mjs "$1"
}

backup_database() {
  # Transfer libpq settings over stdin, never in Docker arguments or a file.
  printf '%s' "$database_url" | node -e '
    const url = new URL(require("node:fs").readFileSync(0, "utf8"))
    for (const part of [url.hostname.replace(/^\[|\]$/g, ""), url.port, url.pathname.slice(1), url.username, url.password])
      process.stdout.write(decodeURIComponent(part) + "\0")
  ' | docker run --rm -i --network docs-hunter-net postgres:17 bash -ec '
    for key in PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD; do
      IFS= read -r -d "" "$key"
      export "$key"
    done
    exec pg_dump --no-password --format=custom
  ' > "$backup.partial"
  # Read the entire archive, including compressed data, before permitting DDL.
  docker run --rm -i --network none postgres:17 pg_restore --exit-on-error --file=/dev/null < "$backup.partial"
  mv "$backup.partial" "$backup"
  echo "Verified migration backup: $backup"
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
    echo "Keep traffic blocked. Check DB and volume before recovery. Backup: $backup, release: $candidate" >&2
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
  local required available
  required=$(volume_check preflight)
  mkdir -p "$root/backups"
  available=$(df -B1 --output=avail "$root/backups" | tail -1)
  [[ $required =~ ^[1-9][0-9]*$ && $available -ge $required ]] || {
    echo 'Check backup disk space (requires at least the DB size)' >&2
    exit 1
  }
  docker run --rm --network none postgres:17 pg_dump --version
  backup="$root/backups/${candidate##*/}.dump"
  migration_started=false
  trap volume_failed EXIT
  compose "$previous" stop
  backup_database
  # Re-check idle state and space after stopping all writers and saving the dump.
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
