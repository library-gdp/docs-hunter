#!/usr/bin/env bash
# Offline contract tests. Only disposable files, fake Docker and fake fetch.
set -euo pipefail
for file in deploy/*.sh; do bash -n "$file"; done
node --check deploy/smoke.mjs
node --check deploy/docker-hub.mjs
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cp -r deploy docs-hunter.yaml "$temp/"
mkdir -p "$temp/packages"
ln -s "$PWD/packages/auth" "$temp/packages/auth"
cd "$temp"
export RELEASE_ROOT=$temp/host PATH=$temp:$PATH
mkdir "$RELEASE_ROOT"
echo DATABASE_URL=postgres://test/db > host/production.env
echo SMOKE_TOKEN=test > host/smoke.env
cat > docker <<'DOCKER'
#!/usr/bin/env bash
echo "$*" >> "$RELEASE_ROOT/log"
case "$1" in
  login) read -r password; [[ $password == test ]] ;;
  buildx)
    [[ "$2 $3 $4" == 'imagetools inspect --raw' ]] || exit 1
    case "${FAIL:-}" in
      existing-app) if [[ $5 == *-app:* ]]; then exit 0; fi ;;
      existing-codex) if [[ $5 == *-codex:* ]]; then exit 0; fi ;;
      registry) echo 'unauthorized' >&2; exit 1 ;;
    esac
    echo "ERROR: $5: not found" >&2
    exit 1 ;;
  tag) ;;
  container)
    case "$*" in
      'container ls -aq') echo container1 ;;
      'container inspect --format {{.Image}} container1')
        [[ ${FAIL:-} != inspect ]] || exit 1
        echo sha256:active ;;
      *) exit 1 ;;
    esac ;;
  pull)
    case "$2" in
      *@sha256:*)
        if [[ ${FAIL:-} == pull ]]; then echo secret-pat >&2; exit 1; fi
        touch "$RELEASE_ROOT/${2##*@}"
        echo "Digest: ${2##*@}" ;;
      *-app:latest) printf 'Digest: sha256:%064d\n' "${APP_NUMBER:-1}" ;;
      *-codex:latest)
        if [[ ${FAIL:-} == pull ]]; then exit 1; fi
        if [[ ${FAIL:-} != digest ]]; then printf 'Digest: sha256:%064d\n' "${CODEX_NUMBER:-2}"; fi ;;
      *) exit 1 ;;
    esac ;;
  image)
    case "$2" in
      inspect)
        if [[ $4 == '{{.Id}}' ]]; then
          [[ -f "$RELEASE_ROOT/${5##*@}" ]]
          exit
        fi
        [[ $4 == *org.opencontainers.image.version*org.opencontainers.image.revision*io.github.library-gdp.docs-hunter.build* ]] || exit 1
        [[ $5 == *@sha256:* || $5 == sha256:partial ]] || exit 1
        tag=$IMAGE_TAG revision=$IMAGE_REVISION build=$IMAGE_BUILD
        case "${FAIL:-}" in
          stale) revision=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ;;
          commit) if [[ $5 == *-codex@* ]]; then revision=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb; fi ;;
          missing) build= ;;
          invalid) tag=latest ;;
          different) if [[ $5 == *-codex@* ]]; then tag=1.2.4; fi ;;
          run) if [[ $5 == *-codex@* ]]; then build=322-2; fi ;;
          mixed) if [[ $5 == *-codex@* ]]; then build=321-3; fi ;;
        esac
        echo "$tag:$revision:$build" ;;
      ls) cat "$RELEASE_ROOT/images" ;;
      rm) [[ ${FAIL:-} != rm || $3 != docs-hunter-ci-app:* ]] ;;
      *) exit 1 ;;
    esac ;;
  push)
    if [[ ${FAIL:-} == codex && $2 == *-codex:"$IMAGE_TAG" ]]; then exit 1; fi
    if [[ ${FAIL:-} == latest && $2 == *:latest ]]; then exit 1; fi
    if [[ ${FAIL:-} != no_digest || $2 != *-codex:* ]]; then printf 'tag: digest: sha256:%064d size: 42\n' 0; fi
    if [[ ${FAIL:-} == push ]]; then exit 1; fi
    ;;
  compose)
    case "$*" in
      *"volume-check.mjs preflight") [[ ${FAIL:-} != busy ]] || exit 1 ;;
      *"volume-check.mjs before") [[ ${FAIL:-} != before ]] || exit 1; printf '%064d\n' 1 ;;
      *"volume-check.mjs after")
        if [[ ${FAIL:-} == corrupt ]]; then printf '%064d\n' 2; else printf '%064d\n' 1; fi ;;
      *"exec -T app node -e"*) cat >/dev/null; [[ ${FAIL:-} != dbtarget ]] || exit 1 ;;
    esac
    [[ -z ${SMOKE_TOKEN:-} ]] || exit 1
    if [[ -f ${5%/*}/production.env ]]; then
      [[ $CONFIG_FILE == "${5%/*}/docs-hunter.yaml" ]] || exit 1
      if [[ ${CHECK_DATABASE:-} == 1 ]]; then
        [[ $7 == "${5%/*}/production.env" ]] || exit 1
      else
        [[ $7 == "$RELEASE_ROOT/production.env" && $9 == "${5%/*}/production.env" ]] || exit 1
      fi
    else
      [[ $7 == "$RELEASE_ROOT/production.env" ]] || exit 1
    fi
    if [[ ${CHECK_DATABASE:-} == 1 ]]; then
      [[ ${DATABASE_URL:-} == 'postgresql://test%40user:p%40ss%3A%2F%24%23%25@postgres.example:22574/docs%20test' ]] || exit 1
    fi
    if [[ $* == *"exec -T -w /srv/apps/mcp app node --import tsx src/bootstrap.ts" ]]; then
      node --input-type=module -e '
        import { json } from "node:stream/consumers"
        import assert from "node:assert/strict"
        assert.deepEqual(await json(process.stdin), {
          username: "alice", password: "secret-$first 한글", project: "first project"
        })' || exit 1
      [[ ${FAIL:-} != bootstrap ]] || exit 1
    fi
    if [[ $* == *"120 app worker" && ${FAIL:-} == health ]]; then
      [[ ${5%/*} == "${HEALTHY_RELEASE:-}" ]] || exit 1
    fi
    if [[ $* == *"src/requeue.ts" && ${FAIL:-} == requeue ]]; then exit 1; fi
    if [[ $* == *"run --rm --no-deps --pull never --user node app pnpm migrate"* && ${FAIL:-} == migrate ]]; then exit 2; fi ;;
  *) exit 1 ;;
esac
DOCKER
cat > timeout <<'TIMEOUT'
#!/usr/bin/env bash
set -eu
if [[ ${CHECK_DATABASE:-} == 1 ]]; then
  [[ $SMOKE_TOKEN == 'secret-$token' ]]
  node "$3" -e 'if (process.env.SMOKE_PROJECT !== "smoke-test" || process.env.SMOKE_MCP_URL !== process.env.EXPECT_URL) process.exit(1)'
fi
echo smoke >> "$RELEASE_ROOT/log"
[[ ${FAIL:-} != smoke ]]
TIMEOUT
chmod +x docker timeout
export REGISTRY_USER=test REGISTRY_PASSWORD=test CONTAINER_REGISTRY=example.org:5000 CONTAINER_REPOSITORY=org/docs
export IMAGE_PREFIX=ci IMAGE_TAG=1.2.3-rc.1 IMAGE_REVISION=1234567890123456789012345678901234567890 IMAGE_BUILD=321-2
(
  # Keep version stamping away from the real manifests linked into this test.
  mkdir -p project/{apps/web,packages/data}
  cd project
  for file in package.json apps/web/package.json packages/data/package.json; do
    echo '{"name":"fixture","private":true,"version":"0.1.0"}' > "$file"
  done
  ln -s ../deploy deploy
  git init -q
  git add package.json apps packages
  git -c user.name=test -c user.email=test@example.org commit -qm initial
  if IMAGE_TAG=0.1.0 bash deploy/prepare-version.sh; then exit 1; fi
  echo unrelated > other
  git add other
  IMAGE_TAG=1.2.3 bash deploy/prepare-version.sh
  [[ $(git diff --cached --name-only) == other ]]
  [[ $(git diff-tree --no-commit-id -r --name-only HEAD | wc -l) == 3 ]]
  node -e 'for (const file of ["package.json","apps/web/package.json","packages/data/package.json"]) {
    const manifest = require("./" + file)
    if (manifest.version !== "1.2.3" || !manifest.private) process.exit(1)
  }'
  if IMAGE_TAG=1.2.3 bash deploy/prepare-version.sh; then exit 1; fi
  IMAGE_TAG=1.2.44-SNAPSHOT bash deploy/prepare-version.sh
  snapshot=$(git rev-parse HEAD)
  IMAGE_TAG=1.2.44-SNAPSHOT bash deploy/prepare-version.sh
  [[ $(git rev-parse HEAD) == "$snapshot" ]]
  if IMAGE_TAG=1.2.3 bash deploy/prepare-version.sh; then exit 1; fi
  [[ $(node -p 'require("./package.json").version') == 1.2.44-SNAPSHOT ]]
  for tag in 1.2.44-snapshot 1.2.44-SNAPSHOT.1 1.2.44-rc.1; do
    IMAGE_TAG="$tag" bash deploy/prepare-version.sh
    if IMAGE_TAG="$tag" bash deploy/prepare-version.sh; then exit 1; fi
  done
)
for invalid in latest v1.2.3 01.2.3 1.2 1.2.3-01 1.2.3-rc..1 1.2.3+meta $'1.2.3\nother' "1.2.3-a$(printf '%0122d' 1)"; do
  if IMAGE_TAG="$invalid" sh deploy/publish.sh; then exit 1; fi
done
if CONTAINER_REGISTRY=https://example.org sh deploy/publish.sh; then exit 1; fi
if CONTAINER_REPOSITORY=org/docs:latest sh deploy/publish.sh; then exit 1; fi
if CONTAINER_REGISTRY=$'example.org\nother.org' sh deploy/publish.sh; then exit 1; fi
[[ ! -e host/log ]]
sh deploy/publish.sh --check
for failure in existing-app existing-codex registry; do
  if FAIL=$failure sh deploy/publish.sh --check; then exit 1; fi
  if FAIL=$failure sh deploy/publish.sh; then exit 1; fi
done
if grep -Eq '^(tag|push) ' host/log; then exit 1; fi
[[ ! -e deploy/images.env ]]
(
  export IMAGE_TAG=1.2.44-SNAPSHOT FAIL=existing-app
  : > host/log
  sh deploy/publish.sh --check
  sh deploy/publish.sh
  sh deploy/publish.sh
  for image in app codex; do
    [[ $(grep -Fxc "push example.org:5000/org/docs-$image:$IMAGE_TAG" host/log) == 2 ]]
  done
  if grep -Eq ':latest|^buildx ' host/log; then exit 1; fi
  [[ $(head -1 deploy/images.env) == "# $IMAGE_TAG" && $(grep -c '@sha256:' deploy/images.env) == 2 ]]
  rm deploy/images.env
)
if FAIL=push sh deploy/publish.sh; then exit 1; fi
if FAIL=codex sh deploy/publish.sh; then exit 1; fi
if FAIL=no_digest sh deploy/publish.sh; then exit 1; fi
if grep -q ':latest' host/log; then exit 1; fi
if FAIL=latest sh deploy/publish.sh; then exit 1; fi
[[ ! -e deploy/images.env ]]
: > host/log
sh deploy/publish.sh
[[ $(head -1 deploy/images.env) == "# $IMAGE_TAG" ]]
grep -Fxq "login example.org:5000 -u test --password-stdin" host/log
grep -Fxq "APP_IMAGE=example.org:5000/org/docs-app@sha256:$(printf '%064d' 0)" deploy/images.env
grep -Fxq "push example.org:5000/org/docs-app:$IMAGE_TAG" host/log
[[ $(grep -c '@sha256:' deploy/images.env) == 2 ]]
grep -Fxq "CODEX_IMAGE=example.org:5000/org/docs-codex@sha256:$(printf '%064d' 0)" deploy/images.env
# Actions variables supply the repository prefix for both images.
: > host/log
CONTAINER_REGISTRY=docker.io CONTAINER_REPOSITORY=org/docs-hunter sh deploy/publish.sh
grep -Fxq "login docker.io -u test --password-stdin" host/log
for image in app codex; do
  repo="docker.io/org/docs-hunter-$image"
  grep -Fxq "tag ci-$image:$IMAGE_TAG $repo:$IMAGE_TAG" host/log
  grep -Fxq "push $repo:$IMAGE_TAG" host/log
  grep -Fxq "tag $repo:$IMAGE_TAG $repo:latest" host/log
  grep -Fxq "push $repo:latest" host/log
  grep -Fxq "${image^^}_IMAGE=$repo@sha256:$(printf '%064d' 0)" deploy/images.env
done
# Clean up past and partial builds without touching production or manual tags.
old=$IMAGE_REVISION-0
cat > host/images <<EOF
docs-hunter-ci-app $old sha256:old
org/docs-hunter-app $old sha256:old
docs-hunter-ci-codex $IMAGE_TAG sha256:partial
org/docs-hunter-codex latest sha256:partial
docs-hunter-ci-app 1.2.0 sha256:manual
org/docs-hunter-codex $old sha256:active
docs-hunter-ci-codex $old sha256:active
docs-hunter-ci-app local sha256:manual
docs-hunter-ci-app ${old}x sha256:manual
docs-hunter-app $old sha256:manual
other/docs-hunter-app $old sha256:other
EOF
cleanup_images() {
  CONTAINER_REGISTRY=docker.io CONTAINER_REPOSITORY=org/docs-hunter sh deploy/cleanup-images.sh
}
: > host/log
if FAIL=inspect cleanup_images; then exit 1; fi
if grep -q '^image rm' host/log; then exit 1; fi
for failure in none rm; do
  : > host/log
  if FAIL=$failure cleanup_images; then [[ $failure == none ]]; else [[ $failure == rm ]]; fi
  diff -u - <(grep '^image rm' host/log) <<EOF
image rm docs-hunter-ci-app:$old
image rm org/docs-hunter-app:$old
image rm docs-hunter-ci-codex:$IMAGE_TAG
EOF
done
: > host/log
reject() {
  if bash deploy/deploy.sh; then echo 'unexpected success' >&2; exit 1; fi
}
export RECOVERY=unverified
reject
export RECOVERY=bootstrap
bash deploy/deploy.sh
if grep -wq db host/log; then exit 1; fi
previous=$(readlink host/current)
reject
export RECOVERY=compatible
: > host/log
echo '      image: ${AUTH_IMAGE:?required}' > "$previous/compose.yaml"
reject 2>error
grep -q 'Manual cutover required' error
[[ ! -s host/log && $(readlink host/current) == "$previous" ]]
cp deploy/compose.yaml "$previous/compose.yaml"
sed -i '/DATABASE_URL/d' "$previous/compose.yaml"
reject 2>error
grep -q 'Manual cutover required' error
[[ ! -s host/log ]]
cp deploy/compose.yaml "$previous/compose.yaml"
sed -i '/DOCUMENT_ROOT/d' "$previous/compose.yaml"
reject 2>error
grep -q MIGRATE_DOCUMENT_VOLUME error
[[ ! -s host/log ]]
cp deploy/compose.yaml "$previous/compose.yaml"
FAIL=migrate reject
[[ $(grep -c 'run --rm' host/log) == 1 && $(grep -c 'up -d --no-deps' host/log) == 0 ]]
: > host/log
FAIL=requeue reject
diff -u - <(awk '/ stop |src\/requeue.ts/ {print $NF}' host/log) <<EOF
worker
codex
src/requeue.ts
EOF
[[ $(tail -1 host/log) == *"$previous/compose.yaml"*"120 app worker" ]]
: > host/log
FAIL=smoke reject
[[ $(grep -c 'src/requeue.ts' host/log) == 2 ]]
[[ $(grep -c 'run --rm' host/log) == 3 && $(grep -c 'up -d --no-deps' host/log) == 4 ]]
[[ $(tail -1 host/log) == *"$previous/compose.yaml"* && $(readlink host/current) == "$previous" ]]
# Exercise the actual remote command with a local SSH stand-in.
cat > git <<'GIT'
#!/usr/bin/env bash
if [[ $* == 'rev-parse HEAD' ]]; then echo "${TEST_HEAD:-$IMAGE_REVISION}"
else echo "$IMAGE_REVISION"; fi
GIT
cat > ssh <<'SSH'
#!/usr/bin/env bash
set -eu
[[ $* == *'StrictHostKeyChecking=yes'* && $* == *'UserKnownHostsFile="known_hosts"'* ]]
[[ $* == *'-p 2222 -l deploy -- prod.example.org '* ]]
[[ -z ${AUTH_PASSWORD:-} && -z ${AUTH_USERNAME:-} && -z ${SMOKE_TOKEN:-} && -z ${POSTGRES_PASSWORD:-} && $* != *'p%40ss'* && $* != *'p@ss'* ]]
export CHECK_DATABASE=1
echo ssh >> "$RELEASE_ROOT/log"
TMPDIR="$RELEASE_ROOT/tmp" sh -c "${!#}"
SSH
chmod +x git ssh
mkdir host/tmp
# The deployment host pulls latest without a local CI artifact.
mv deploy/images.env manual.env
unset CONTAINER_REGISTRY
export CONTAINER_REPOSITORY=org/docs-hunter
export PROD_USER=deploy PROD_HOST=prod.example.org PROD_PORT=2222 PROD_KEY=key PROD_KNOWN_HOSTS=known_hosts
: > host/log
export POSTGRES_HOST=postgres.example POSTGRES_PORT=22574 POSTGRES_DB='docs test'
export BOOTSTRAP=false SMOKE_TEST=true CODEX_HOME=/srv/login CODEX_UID=1201 CODEX_GID=1202
export WEB_URL=https://web.test
export SMOKE_PROJECT=smoke-test SMOKE_TOKEN='secret-$token' EXPECT_URL=$WEB_URL/mcp
unset SMOKE_MCP_URL
export POSTGRES_USER='test@user' POSTGRES_PASSWORD='p@ss:/$#%'
if POSTGRES_PASSWORD='' bash deploy/production.sh 2>error; then exit 1; fi
grep -q POSTGRES_PASSWORD error
if POSTGRES_HOST='host/db' bash deploy/production.sh 2>error; then exit 1; fi
grep -q POSTGRES_HOST error
for invalid in '' 0 65536 abc; do
  if POSTGRES_PORT="$invalid" bash deploy/production.sh 2>error; then exit 1; fi
  grep -q POSTGRES_PORT error
  if PROD_PORT="$invalid" bash deploy/production.sh 2>error; then exit 1; fi
  grep -q PROD_PORT error
done
for invalid in 'CODEX_HOME=/' 'CODEX_UID=0' 'CODEX_GID=-1' 'WEB_URL=http://web.test' \
  'WEB_URL=https://web.test/path' 'WEB_URL=https://user@web.test' \
  'SMOKE_TOKEN=' $'SMOKE_TOKEN=bad\nline' $'SMOKE_PROJECT=p\nOTHER=x'; do
  if env "$invalid" bash deploy/production.sh 2>error; then exit 1; fi
  grep -q "${invalid%%=*}" error
done
if PROD_HOST='' bash deploy/production.sh 2>error; then exit 1; fi
grep -q PROD_HOST error
if TEST_HEAD=other bash deploy/production.sh; then exit 1; fi
if CONTAINER_REPOSITORY=org/docs:tag bash deploy/production.sh; then exit 1; fi
if CONTAINER_REGISTRY=https://example.org bash deploy/production.sh; then exit 1; fi
[[ ! -s host/log ]]
for failure in pull digest missing invalid stale different mixed; do
  : > host/log
  if FAIL=$failure bash deploy/production.sh >output 2>&1; then exit 1; fi
  [[ $(readlink host/current) == "$previous" ]]
  if grep -q '^compose ' host/log; then exit 1; fi
done
grep -q 'Mismatched latest images' output
if FAIL=smoke bash deploy/production.sh >output 2>&1; then exit 1; fi
grep -q 'Restoring ' output
if grep -Eq 'p@ss|p%40ss' output host/log; then exit 1; fi
[[ $(readlink host/current) == "$previous" && -z $(ls -A host/tmp) ]]
: > host/log
bash deploy/production.sh
[[ $(readlink host/current) != "$previous" && -z $(ls -A host/tmp) ]]
if grep -REq 'p@ss|p%40ss|secret-' host output; then exit 1; fi
[[ $(grep -c 'pnpm migrate' host/log) == 1 && $(tail -1 host/log) == smoke ]]
if grep -wq db host/log; then exit 1; fi
previous=$(readlink host/current)
grep -Fxq "pull docker.io/org/docs-hunter-app:latest" host/log
grep -Fxq "pull docker.io/org/docs-hunter-codex:latest" host/log
diff -u - "$previous/images.env" <<EOF
# $IMAGE_TAG
APP_IMAGE=docker.io/org/docs-hunter-app@sha256:$(printf '%064d' 1)
CODEX_IMAGE=docker.io/org/docs-hunter-codex@sha256:$(printf '%064d' 2)
EOF
grep -Fxq CODEX_HOME=/srv/login "$previous/production.env"
grep -Fxq '  web: https://web.test' "$previous/docs-hunter.yaml"
grep -Fxq '  max_content_bytes: 1048576' "$previous/docs-hunter.yaml"
[[ $(stat -c %a "$previous/docs-hunter.yaml") == 644 ]]
# Simulate the two Jenkins SSH sessions with a disposable host and Docker login.
(
  export RELEASE_ROOT=$temp/poll DOCKER_CONFIG=$temp/docker-config
  export APP_NUMBER=1 CODEX_NUMBER=2
  mkdir -p poll/tmp "$DOCKER_CONFIG"
  unset SMOKE_TOKEN SMOKE_PROJECT PRIVATE
  cat > registry.mjs <<'JS'
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
const { RELEASE_ROOT, APP_NUMBER, CODEX_NUMBER, FAIL, PRIVATE } = process.env
global.fetch = async (address, { method, headers, signal, redirect }) => {
  const url = new URL(address)
  const auth = headers.Authorization
  assert.equal(redirect, 'error')
  assert.ok(signal instanceof AbortSignal)
  if (url.origin === 'https://auth.docker.io') {
    assert.equal(method, 'GET')
    assert.equal(url.pathname, '/token')
    assert.equal(url.searchParams.get('service'), 'registry.docker.io')
    assert.deepEqual(url.searchParams.getAll('scope'), ['repository:org/docs-hunter-app:pull', 'repository:org/docs-hunter-codex:pull'])
    assert.equal(auth, PRIVATE ? 'Basic ' + Buffer.from('reader:secret-pat').toString('base64') : undefined)
    if (FAIL === 'auth') return new Response('secret-pat', { status: 401 })
    if (FAIL === 'network') throw Error('secret-pat')
    return Response.json({ token: 'secret-bearer' })
  }
  assert.equal(url.origin, 'https://registry-1.docker.io')
  assert.equal(method, 'HEAD')
  assert.equal(auth, 'Bearer secret-bearer')
  assert.match(headers.Accept, /application\/vnd\.oci\.image\.index/)
  assert.match(headers.Accept, /application\/vnd\.docker\.distribution\.manifest\.v2/)
  const [, image] = url.pathname.match(/^\/v2\/org\/docs-hunter-(app|codex)\/manifests\/latest$/)
  appendFileSync(RELEASE_ROOT + '/log', 'HEAD ' + image + '\n')
  let digest = 'sha256:' + (image === 'app' ? APP_NUMBER : CODEX_NUMBER).padStart(64, '0')
  if (image === 'codex') {
    if (FAIL === 'rate') return new Response(null, { status: 429 })
    if (FAIL === 'denied') return new Response(null, { status: 403 })
    if (FAIL === 'missing-header') return new Response()
    if (FAIL === 'invalid-header') digest = 'sha256:secret-bearer'
  }
  return new Response(null, { headers: { 'docker-content-digest': digest } })
}
JS
  poll() (
    unset POSTGRES_USER POSTGRES_PASSWORD POSTGRES_HOST WEB_URL
    NODE_OPTIONS="--import=$temp/registry.mjs" bash deploy/production.sh --poll
  )
  auto() {
    BOOTSTRAP=true MIGRATE_DOCUMENT_VOLUME=true SMOKE_TEST=true bash deploy/production.sh --auto "$1"
  }
  # No credential or host setup beyond SSH is needed to skip a fresh install.
  poll >selection
  [[ ! -s selection && ! -e poll/current ]]
  cp -r "$previous" poll/initial
  ln -s "$RELEASE_ROOT/initial" poll/current
  skip_poll() {
    : > poll/log
    poll >selection 2>output
    [[ ! -s selection ]]
    if grep -Eq '^(pull|image|compose|smoke)' poll/log; then exit 1; fi
  }
  skip_poll
  grep -q 'unchanged' output
  [[ $(grep -c '^HEAD ' poll/log) == 2 ]]
  (
    exec 8>poll/deploy.lock
    flock -n 8
    if poll >selection 2>output; then exit 1; fi
    grep -q deploy.lock output
  )
  APP_NUMBER=3 skip_poll
  grep -q 'waiting for both' output
  CODEX_NUMBER=4 skip_poll
  grep -q 'waiting for both' output
  touch poll/auto-deploy.paused
  skip_poll
  if grep -q HEAD poll/log; then exit 1; fi
  rm poll/auto-deploy.paused

  export APP_NUMBER=3 CODEX_NUMBER=4 PRIVATE=1
  encoded=$(node -p "Buffer.from('reader:secret-pat').toString('base64')")
  printf '{"auths":{"https://index.docker.io/v1/":{"auth":"%s"}}}\n' "$encoded" > "$DOCKER_CONFIG/config.json"
  reject_poll() {
    : > poll/log
    if poll >selection 2>output; then exit 1; fi
    [[ ! -s selection && $(readlink poll/current) == "$RELEASE_ROOT/initial" ]]
    if grep -Eq "^compose |secret-|$encoded" poll/log output; then exit 1; fi
  }
  for failure in auth denied rate network missing-header invalid-header; do
    FAIL=$failure reject_poll
    grep -q 'Docker Hub lookup failed' output
    if grep -Eq '^(pull|image)' poll/log; then exit 1; fi
  done
  TEST_HEAD=other reject_poll
  [[ ! -s poll/log ]]
  CONTAINER_REGISTRY=example.org reject_poll
  grep -q 'Polling requires docker.io' output
  sed -i '/DOCUMENT_ROOT/d' poll/initial/compose.yaml
  MIGRATE_DOCUMENT_VOLUME=true reject_poll
  grep -q MIGRATE_DOCUMENT_VOLUME output
  cp deploy/compose.yaml poll/initial/compose.yaml
  sed -i 's/@sha256:.*/:latest/' poll/initial/images.env
  reject_poll
  cp "$previous/images.env" poll/initial/images.env
  FAIL=pull reject_poll
  for failure in stale commit different run mixed missing invalid; do
    FAIL=$failure reject_poll
    grep -q 'image inspect' poll/log
  done
  IMAGE_TAG=1.2.3-SNAPSHOT reject_poll
  grep -q SNAPSHOT output
  [[ -z $(find poll -name 'release.*' -o -name 'failed.*') ]]

  # A configured helper overrides auths. No secrets leave the fake host.
  cat > docker-credential-mock <<'HELPER'
#!/usr/bin/env bash
[[ $1 == get && $(cat) == https://index.docker.io/v1/ ]] || exit 1
echo '{"Username":"reader","Secret":"secret-pat"}'
if [[ ${FAIL:-} == helper ]]; then echo secret-pat >&2; exit 1; fi
HELPER
  chmod +x docker-credential-mock
  echo '{"credsStore":"mock","auths":{"https://index.docker.io/v1/":{"auth":"invalid"}}}' > "$DOCKER_CONFIG/config.json"
  FAIL=helper reject_poll
  rm -f poll/sha256:*
  : > poll/log
  selected=$(poll 2>output)
  [[ $selected == *" sha256:$(printf '%064d' 3) sha256:$(printf '%064d' 4)" ]]
  # Pause even after selection, then move latest and deploy only the pinned pair.
  touch poll/auto-deploy.paused
  auto "$selected"
  [[ -z $(find poll -name 'release.*') && $(readlink poll/current) == "$RELEASE_ROOT/initial" ]]
  rm poll/auto-deploy.paused
  if auto 'malformed selection'; then exit 1; fi
  # Even a manual redeploy of the old digests invalidates a pending selection.
  cp -r poll/initial poll/replaced
  ln -sfn "$RELEASE_ROOT/replaced" poll/current
  auto "$selected" 2>skipped
  grep -q 'current changed' skipped
  [[ $(readlink poll/current) == "$RELEASE_ROOT/replaced" ]]
  ln -sfn "$RELEASE_ROOT/initial" poll/current
  if FAIL=mixed auto "$selected" >>output 2>&1; then exit 1; fi
  [[ -z $(find poll -name 'release.*' -o -name 'failed.*') ]]
  APP_NUMBER=5 CODEX_NUMBER=6 auto "$selected" >>output 2>&1
  active=$(readlink poll/current)
  [[ $active != "$RELEASE_ROOT/initial" && -s $active/production.env && -s $active/docs-hunter.yaml ]]
  for image in app codex; do
    number=3
    if [[ $image == codex ]]; then number=4; fi
    ref="docker.io/org/docs-hunter-$image@sha256:$(printf '%064d' "$number")"
    grep -Fxq "pull $ref" poll/log
    grep -Fxq "${image^^}_IMAGE=$ref" poll/current/images.env
  done
  auto "$selected"
  [[ $(grep -c 'pnpm migrate' poll/log) == 1 && $(grep -c '^HEAD ' poll/log) == 2 && $(grep -c '^pull ' poll/log) == 2 ]]
  if grep -Eq ":latest|^smoke|volume-check|bootstrap.ts|secret-|$encoded|p%40ss" poll/log output; then exit 1; fi
  skip_poll
  grep -q 'unchanged' output

  # A failed cutover restores current. Neither replay nor a later timer retries it.
  export APP_NUMBER=5 CODEX_NUMBER=6
  selected=$(poll)
  if HEALTHY_RELEASE="$active" FAIL=health auto "$selected" >output 2>&1; then exit 1; fi
  grep -Fq "Restoring $active" output
  auto "$selected"
  [[ $(readlink poll/current) == "$active" && $(grep -c 'pnpm migrate' poll/log) == 1 ]]
  skip_poll
  grep -q 'previously failed' output
  export APP_NUMBER=7 CODEX_NUMBER=8
  selected=$(poll)
  auto "$selected"
  [[ $(readlink poll/current) != "$active" ]]
  active=$(readlink poll/current)

  # Migration failures also block the pair. A manual retry can deploy it twice.
  export APP_NUMBER=9 CODEX_NUMBER=10
  selected=$(poll)
  if FAIL=migrate auto "$selected"; then exit 1; fi
  [[ $(readlink poll/current) == "$active" ]]
  skip_poll
  grep -q 'previously failed' output
  export SMOKE_TEST=false
  touch poll/auto-deploy.paused
  bash deploy/production.sh
  [[ $(readlink poll/current) != "$active" ]]
  rm poll/auto-deploy.paused
  active=$(readlink poll/current)
  bash deploy/production.sh
  [[ $(readlink poll/current) != "$active" && $(grep -c 'pnpm migrate' poll/log) == 2 ]]
  [[ ! -e "poll/failed.sha256:$(printf '%064d' 9)_sha256:$(printf '%064d' 10)" ]]
  skip_poll
  grep -q 'unchanged' output
  [[ -z $(ls -A poll/tmp) ]]
)
# The DB-only release cannot be replaced by a normal build. Exercise the
# explicit transition under the real SSH framing and deployment lock.
(
  export MIGRATE_DOCUMENT_VOLUME=true
  legacy=$previous
  migration_rejected() {
    : > host/log
    if bash deploy/production.sh >output 2>&1; then exit 1; fi
    [[ $(readlink host/current) == "$previous" ]]
  }
  BOOTSTRAP=true migration_rejected
  [[ ! -s host/log ]]
  MIGRATE_DOCUMENT_VOLUME=typo migration_rejected
  [[ ! -s host/log ]]
  migration_rejected
  grep -q 'Already using' output
  sed -i '/DOCUMENT_ROOT/d' "$previous/compose.yaml"
  MIGRATE_DOCUMENT_VOLUME=false migration_rejected
  grep -q 'Use MIGRATE_DOCUMENT_VOLUME' output
  for failure in mixed dbtarget busy; do
    FAIL=$failure migration_rejected
    if grep -Eq ' stop$|pnpm migrate' host/log; then exit 1; fi
  done
  FAIL=before migration_rejected
  grep -q ' stop$' host/log
  grep -Fq "Restoring $previous" output
  if grep -q 'pnpm migrate' host/log; then exit 1; fi
  for failure in migrate corrupt health smoke; do
    FAIL=$failure migration_rejected
    grep -q 'Keep traffic blocked' output
    if grep -q 'Restoring' output; then exit 1; fi
    if [[ $failure == corrupt ]]; then
      grep -q 'content mismatch' output
      if grep -q ' up -d' host/log; then exit 1; fi
    fi
    if [[ $failure == smoke || $failure == health ]]; then [[ $(tail -1 host/log) == *' stop' ]]; fi
  done
  : > host/log
  bash deploy/production.sh >output 2>&1
  next=$(readlink host/current)
  [[ $next != "$previous" && ! -e host/backups ]]
  diff -u - <(awk '/volume-check.mjs| stop$|pnpm migrate|^smoke$/ {print $NF}' host/log) <<EOF
preflight
stop
before
migrate
after
smoke
EOF
  # A successful transition must not be repeated, even without a smoke token.
  previous=$next
  export SMOKE_TEST=false
  unset SMOKE_TOKEN SMOKE_PROJECT
  migration_rejected
  grep -q 'Already using' output
  ln -sfn "$legacy" host/current
  : > host/log
  bash deploy/production.sh >output 2>&1
  grep -q 'Verified all document versions' output
  grep -q 'SMOKE_TEST=false' output
  if grep -REq 'p@ss|p%40ss|secret-' host output; then exit 1; fi
)
previous=$(readlink host/current)
mkdir -p fresh/tmp
if RELEASE_ROOT=$temp/fresh bash deploy/production.sh; then exit 1; fi
(
  export RELEASE_ROOT=$temp/fresh BOOTSTRAP=true
  unset SMOKE_TOKEN SMOKE_PROJECT
  export AUTH_USERNAME=alice AUTH_PASSWORD='secret-$first 한글' BOOTSTRAP_PROJECT='first project'
  for invalid in AUTH_USERNAME= AUTH_PASSWORD= BOOTSTRAP_PROJECT=a/b; do
    if env "$invalid" bash deploy/production.sh 2>error; then exit 1; fi
    grep -q "${invalid%%=*}" error
  done
  if FAIL=health bash deploy/production.sh; then exit 1; fi
  [[ ! -L fresh/current && $(tail -1 fresh/log) == *" stop app" ]]
  if grep -q bootstrap.ts fresh/log; then exit 1; fi
  if FAIL=bootstrap bash deploy/production.sh; then exit 1; fi
  [[ ! -L fresh/current && $(tail -1 fresh/log) == *" stop app" ]]
  bash deploy/production.sh >output 2>&1
  [[ -L fresh/current && $(tail -1 fresh/log) == *"src/bootstrap.ts" ]]
  if grep -REq 'secret-|alice' fresh output; then exit 1; fi
  if grep -qx smoke fresh/log; then exit 1; fi
  if bash deploy/production.sh; then exit 1; fi
  unset AUTH_USERNAME AUTH_PASSWORD BOOTSTRAP_PROJECT
  export BOOTSTRAP=false
  unset SMOKE_TEST
  for mode in default false; do
    before=$(readlink fresh/current)
    if [[ $mode == false ]]; then export SMOKE_TEST=false; fi
    FAIL=smoke bash deploy/production.sh >output
    grep -q 'SMOKE_TEST=false' output
    [[ $(readlink fresh/current) != "$before" ]]
    if grep -qx smoke fresh/log; then exit 1; fi
  done
  before=$(readlink fresh/current)
  if HEALTHY_RELEASE="$before" FAIL=health bash deploy/production.sh; then exit 1; fi
  [[ $(readlink fresh/current) == "$before" && $(tail -1 fresh/log) == *"$before/compose.yaml"* ]]
  if SMOKE_TEST=invalid bash deploy/production.sh; then exit 1; fi
  export SMOKE_TEST=true
  if SMOKE_PROJECT=smoke-test bash deploy/production.sh 2>error; then exit 1; fi
  grep -q SMOKE_TOKEN error
  if SMOKE_TOKEN=valid bash deploy/production.sh 2>error; then exit 1; fi
  grep -q SMOKE_PROJECT error
  SMOKE_TOKEN='secret-$token' SMOKE_PROJECT=smoke-test bash deploy/production.sh
  [[ $(tail -1 fresh/log) == smoke && $(grep -c bootstrap.ts fresh/log) == 2 ]]
)
: > host/log
if CODEX_UID=1300 FAIL=smoke bash deploy/production.sh; then exit 1; fi
[[ $(tail -1 host/log) == *"$previous/production.env"* ]]
grep -Fxq CODEX_UID=1201 "$previous/production.env"
AUTH_ISSUER=https://old.test MCP_URL=https://old.test/mcp SMOKE_MCP_URL=https://old.test/mcp bash deploy/production.sh
previous=$(readlink host/current)
unset SMOKE_TOKEN
mv manual.env deploy/images.env
# The previous integrated app still needs CODEX_BIN and exclusive access to the login.
sed -i '/CODEX_IMAGE/d' "$previous/compose.yaml"
: > host/log
FAIL=smoke reject
grep -q ' stop app$' host/log
grep -q ' stop codex$' host/log
[[ $(tail -1 host/log) == *"$previous/compose.yaml"*"120 app" ]]
bash deploy/deploy.sh
[[ $(readlink host/current) != "$previous" ]]
sed -i 's/@sha256:.*/:latest/' deploy/images.env
reject
cat > mock.mjs <<'MOCK'
let content
global.fetch = async (url, init) => {
  if (!init.body) return new Response('web')
  const { method, params } = JSON.parse(init.body)
  if (method === 'resources/read') {
    const { uri } = params
    const html = uri.endsWith('/html')
    return Response.json({ result: { contents: [{ uri, mimeType: html ? 'text/html' : 'text/plain',
      text: html ? '<p>check</p>' : content }] } })
  }
  if (params.name === 'upload_document') content = params.arguments.content
  return Response.json({ result: { structuredContent: {
    status: process.env.RENDER_STATUS, url: 'https://example.org/projects/p/documents/d/versions/v',
    jobId: 'j', versionId: 'v',
  } } })
}
MOCK
export SMOKE_TOKEN=test SMOKE_PROJECT=test SMOKE_MCP_URL=https://example.org/mcp
RENDER_STATUS=ready node --import ./mock.mjs deploy/smoke.mjs
if RENDER_STATUS=failed node --import ./mock.mjs deploy/smoke.mjs 2>/dev/null; then exit 1; fi
echo 'Offline release tests passed'
