import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const mock = process.argv[2] === '--mock'
const { CODEX_UID, CODEX_GID, CODEX_HOME, ...env } = process.env
const worker = mock ? {} : { uid: Number(CODEX_UID), gid: Number(CODEX_GID) }
if (!mock && ![worker.uid, worker.gid].every(id => Number.isSafeInteger(id) && id > 0 && id <= 2147483647))
  throw new Error('Non-root CODEX_UID and CODEX_GID required')

// Keep the network services out of the worker's private login directory.
const uid = worker.uid === 1000 ? 10001 : 1000
const service = mock ? {} : { uid, gid: uid }
const children = new Set()
let stopping = false
function stop(code) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const child of children) child.kill('SIGTERM')
}
process.on('SIGTERM', () => stop(0))
process.on('SIGINT', () => stop(0))

function run(cwd, args, identity = service, extra = {}) {
  const child = spawn(process.execPath, args, {
    cwd, ...identity, stdio: 'inherit', env: { ...env, HOME: '/tmp', ...extra },
  })
  children.add(child)
  child.on('error', error => console.error(cwd, error.code))
  child.once('close', (code, signal) => {
    children.delete(child)
    if (!stopping) console.error(cwd, args.at(-1), 'exited', code, signal)
    stop(1)
  })
}

run('packages/auth', ['--import', 'tsx', 'src/server.ts'])
run('apps/mcp', ['--import', 'tsx', 'src/server.ts'])
run('apps/web', ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1'])
run('.', ['gateway.mjs'])
// Acceptance checks the pending version before allowing rendering.
while (mock && !stopping && !existsSync('/tmp/start-worker')) await delay(100)
if (!stopping) run('packages/worker', ['--import', 'tsx', mock ? 'test/mock.ts' : 'src/main.ts'],
  worker, mock ? {} : { CODEX_HOME })
