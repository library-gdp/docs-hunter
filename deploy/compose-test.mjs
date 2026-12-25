// Resolve both projects without a daemon, repository .env or real login.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

function config(...overrides) {
  const output = execFileSync('docker', [
    'compose', '--env-file', '/dev/null', '-f', 'deploy/compose.yaml', ...overrides,
    'config', '--format', 'json',
  ], {
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME,
      POSTGRES_PASSWORD: 'test', APP_IMAGE: 'test',
      CODEX_HOME: '/fixture/login', CODEX_BIN: '/fixture/native',
      CODEX_UID: '1201', CODEX_GID: '1202',
    },
  })
  return JSON.parse(output).services
}

const production = config()
assert.deepEqual(Object.keys(production).sort(), ['app', 'db'])
const { app, db } = production
for (const [service, published, target] of [[app, '8870', 8870], [db, '22574', 5432]]) {
  assert.equal(service.ports.length, 1)
  assert.equal(service.ports[0].host_ip, '127.0.0.1')
  assert.equal(service.ports[0].published, published)
  assert.equal(service.ports[0].target, target)
}
assert.equal(app.environment.CODEX_UID, '1201')
assert.equal(app.environment.CODEX_GID, '1202')
assert.equal(app.environment.CODEX_HOME, '/var/lib/codex')
for (const [source, target, readOnly] of [
  ['/fixture/native', '/usr/local/bin/codex', true],
  ['/fixture/login', '/var/lib/codex', false],
]) {
  const mount = app.volumes.find(v => v.target === target)
  assert.equal(mount.type, 'bind')
  assert.equal(mount.source, source)
  assert.equal(Boolean(mount.read_only), readOnly)
  assert.equal(mount.bind.create_host_path, false)
}

const mock = config('-f', 'deploy/compose.test.yaml')
assert.deepEqual(mock.app.command, ['node', 'start.mjs', '--mock'])
assert.equal(mock.app.user, 'node')
assert.deepEqual(mock.app.volumes, app.volumes.filter(v => v.target === '/srv/docs-hunter.yaml'))
assert.doesNotMatch(JSON.stringify([db, mock]), /\/fixture\/|CODEX_|\/var\/lib\/codex|\/usr\/local\/bin\/codex/)
