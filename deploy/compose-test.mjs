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
      CODEX_HOME: '/fixture/login', CODEX_IMAGE: 'test-codex',
      CODEX_UID: '1201', CODEX_GID: '1202',
    },
  })
  return JSON.parse(output)
}

const { services: production, networks } = config()
assert.deepEqual(Object.keys(production).sort(), ['app', 'codex', 'db', 'worker'])
const { app, db } = production
for (const [service, published, target] of [[app, '8870', 8870], [db, '22574', 5432]]) {
  assert.equal(service.ports.length, 1)
  assert.equal(service.ports[0].host_ip, '127.0.0.1')
  assert.equal(service.ports[0].published, published)
  assert.equal(service.ports[0].target, target)
}
const { worker, codex } = production
assert.equal(networks['codex-api'].internal, true)
assert.deepEqual(Object.keys(worker.networks).sort(), ['codex-api', 'default'])
assert.deepEqual(Object.keys(codex.networks).sort(), ['codex-api', 'codex-egress'])
for (const service of [app, db]) assert.deepEqual(Object.keys(service.networks), ['default'])
assert.equal(worker.depends_on.codex.condition, 'service_healthy')
assert.equal(worker.environment.CODEX_GATEWAY_URL, 'http://codex:8080')
assert.equal(worker.user, 'node')
assert.equal(codex.user, '1201:1202')
assert.equal(codex.ports, undefined)
assert.equal(codex.environment.CODEX_HOME, '/var/lib/codex')
assert.equal(codex.volumes.length, 1)
assert.equal(codex.volumes[0].source, '/fixture/login')
assert.equal(codex.volumes[0].bind.create_host_path, false)
assert.doesNotMatch(JSON.stringify(codex), /DATABASE_URL|CONFIG_PATH/)
assert.doesNotMatch(JSON.stringify([db, app, worker]), /\/fixture\/|CODEX_HOME/)
const { services: mock } = config('-f', 'deploy/compose.test.yaml')
assert.deepEqual(Object.keys(mock).sort(), ['app', 'db', 'worker'])
assert.deepEqual(mock.worker.command, ['node', '--import', 'tsx', 'test/mock.ts'])
assert.doesNotMatch(JSON.stringify(mock), /\/fixture\/|CODEX_|codex-api/)
