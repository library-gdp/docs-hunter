// Resolve both projects without a daemon, repository .env or real login.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const { parse } = createRequire(resolve('packages/auth/package.json'))('yaml')
const composeFile = 'deploy/compose.yaml'
const url = 'postgresql://user:pass@postgres.example:5432/docs'
function config(...overrides) {
  const output = execFileSync('docker', [
    'compose', '--env-file', '/dev/null', '-f', composeFile, ...overrides,
    'config', '--format', 'json',
  ], {
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME,
      DATABASE_URL: url, ...(overrides.length && { POSTGRES_PASSWORD: 'test' }), APP_IMAGE: 'test',
      CODEX_HOME: '/fixture/login', CODEX_IMAGE: 'test-codex',
      CODEX_UID: '1201', CODEX_GID: '1202',
    },
  })
  return JSON.parse(output)
}

const { services: production, networks, volumes } = config()
assert.deepEqual(Object.keys(production).sort(), ['app', 'codex', 'worker'])
assert.ok(volumes.documents)
const { app, worker, codex } = production
assert.equal(app.environment.DATABASE_URL, url)
assert.equal(worker.environment.DATABASE_URL, url)
assert.equal(app.ports.length, 1)
assert.equal(app.ports[0].host_ip, '127.0.0.1')
assert.equal(app.ports[0].published, '8870')
assert.equal(app.ports[0].target, 8870)
assert.equal(networks.default.name, 'docs-hunter-net')
assert.equal(networks.default.external, true)
assert.equal(networks['app-services'].name, 'app-services')
assert.equal(networks['app-services'].external, true)
assert.equal(networks['codex-api'].internal, true)
assert.deepEqual(Object.keys(worker.networks).sort(), ['codex-api', 'default'])
assert.deepEqual(Object.keys(codex.networks).sort(), ['codex-api', 'default'])
assert.deepEqual(Object.keys(app.networks).sort(), ['app-services', 'default'])
assert.equal(worker.depends_on.codex.condition, 'service_healthy')
assert.equal(worker.environment.CODEX_GATEWAY_URL, 'http://codex:8080')
assert.equal(worker.user, 'node')
assert.equal(codex.user, '1201:1202')
assert.equal(codex.ports, undefined)
assert.equal(codex.environment.CODEX_HOME, '/var/lib/codex')
assert.equal(codex.volumes.length, 2)
for (const service of [app, worker, codex]) {
  assert.equal(service.environment.DATABASE_URL, url)
  assert.ok(service.volumes.some(v => v.source === 'documents' && v.target === service.environment.DOCUMENT_ROOT))
}
const login = codex.volumes.find(v => v.target === codex.environment.CODEX_HOME)
assert.equal(login?.type, 'bind')
assert.equal(login.source, '/fixture/login')
// Compose 2.38.2 serializes create_host_path: false as bind: {}.
// Check the explicit opt-out in the source as well as the resolved mount.
const source = parse(readFileSync(composeFile, 'utf8'))
const loginSpec = source.services.codex.volumes.find(v => v.target === login.target)
assert.equal(loginSpec?.bind?.create_host_path, false, 'Codex login must set create_host_path: false')
if ('create_host_path' in login.bind) assert.equal(login.bind.create_host_path, false)
assert.doesNotMatch(JSON.stringify(codex), /CONFIG_PATH/)
assert.doesNotMatch(JSON.stringify([app, worker]), /\/fixture\/|CODEX_HOME/)
const { services: mock, networks: testNetworks } = config('-f', 'deploy/compose.test.yaml')
assert.deepEqual(Object.keys(testNetworks), ['default'])
assert.notEqual(testNetworks.default.name, networks.default.name)
assert.ok(!testNetworks.default.external)
for (const service of Object.values(mock)) {
  assert.deepEqual(Object.keys(service.networks), ['default'])
}
assert.deepEqual(Object.keys(mock).sort(), ['app', 'db', 'worker'])
assert.deepEqual(mock.worker.command, ['node', '--import', 'tsx', 'test/mock.ts'])
assert.doesNotMatch(JSON.stringify(mock), /\/fixture\/|CODEX_|codex-api/)
assert.equal(mock.db.image, 'postgres:17-alpine')
assert.equal(mock.db.ports.length, 1)
assert.equal(mock.db.ports[0].host_ip, '127.0.0.1')
assert.equal(mock.db.ports[0].published, '15432')
assert.equal(mock.db.ports[0].target, 15432)
assert.equal(mock.db.environment.PGPORT, '15432')
assert.equal(mock.app.ports.length, 1)
assert.equal(mock.app.ports[0].host_ip, '127.0.0.1')
assert.equal(mock.app.ports[0].published, '18870')
assert.equal(mock.app.ports[0].target, 8870)
for (const service of [mock.app, mock.worker]) {
  assert.equal(service.environment.DATABASE_URL, 'postgres://hunter:test@db:15432/hunter')
  assert.equal(service.depends_on.db.condition, 'service_healthy')
}

// The collector reaches Loki on the existing network without proxy credentials.
const collector = JSON.parse(execFileSync('docker', [
  'compose', '--env-file', 'deploy/alloy/.env.example', '-f', 'deploy/alloy/compose.yaml',
  'config', '--format', 'json',
], { env: { PATH: process.env.PATH, HOME: process.env.HOME } }))
const { alloy } = collector.services
assert.deepEqual(Object.keys(collector.services), ['alloy'])
assert.equal(collector.name, 'docs-hunter-alloy')
assert.deepEqual(Object.keys(alloy.networks), ['app-services'])
assert.equal(collector.networks['app-services'].name, 'app-services')
assert.equal(collector.networks['app-services'].external, true)
assert.equal(alloy.ports, undefined)
assert.equal(alloy.environment.LOG_PROJECT, 'docs-hunter')
assert.equal(alloy.environment.LOKI_PUSH_URL, 'http://loki:3100/loki/api/v1/push')
assert.deepEqual(Object.keys(alloy.environment).sort(), [
  'LOG_ENVIRONMENT', 'LOG_HOST', 'LOG_PROJECT', 'LOKI_PUSH_URL',
])
assert.equal(alloy.secrets, undefined)
assert.equal(collector.secrets, undefined)
assert.deepEqual(alloy.volumes.map(v => v.target).sort(), [
  '/etc/alloy/config.alloy', '/etc/alloy/entrypoint.sh', '/var/lib/alloy/data', '/var/run/docker.sock',
])
assert.ok(alloy.volumes.filter(v => v.type === 'bind').every(v => v.read_only))
assert.ok(alloy.volumes.some(v => v.source === 'alloy-data' && v.target === '/var/lib/alloy/data'))
