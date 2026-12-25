// Resolve both projects without a daemon, repository .env or real login.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

function config(...overrides) {
  const output = execFileSync('docker', [
    'compose', '--env-file', '/dev/null', '-f', 'deploy/compose.yaml', ...overrides,
    '--profile', 'ops', 'config', '--format', 'json',
  ], {
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME,
      POSTGRES_PASSWORD: 'test', WEB_IMAGE: 'test', AUTH_IMAGE: 'test',
      MCP_IMAGE: 'test', WORKER_IMAGE: 'test',
      CODEX_HOME: '/fixture/login', CODEX_BIN: '/fixture/native',
      CODEX_UID: '1201', CODEX_GID: '1202',
    },
  })
  return JSON.parse(output).services
}

const { worker, ...others } = config()
assert.equal(worker.user, '1201:1202')
assert.equal(worker.environment.CODEX_HOME, '/var/lib/codex')
for (const [source, target, readOnly] of [
  ['/fixture/native', '/usr/local/bin/codex', true],
  ['/fixture/login', '/var/lib/codex', false],
]) {
  const mount = worker.volumes.find(v => v.target === target)
  assert.equal(mount.type, 'bind')
  assert.equal(mount.source, source)
  assert.equal(Boolean(mount.read_only), readOnly)
  assert.equal(mount.bind.create_host_path, false)
}

const mock = config('-f', 'deploy/compose.test.yaml')
assert.deepEqual(mock.worker.command, ['pnpm', 'start:mock'])
assert.equal(mock.worker.user, 'node')
assert.deepEqual(mock.worker.volumes, mock.auth.volumes)
assert.doesNotMatch(JSON.stringify([others, mock]), /\/fixture\/|CODEX_|\/var\/lib\/codex|\/usr\/local\/bin\/codex/)
