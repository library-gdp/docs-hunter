import { log } from './packages/data/src/log.ts'
import { spawn } from 'node:child_process'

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

function run(service, cwd, args) {
  const child = spawn(process.execPath, args, {
    cwd, stdio: 'inherit', env: { ...process.env, HOME: '/tmp' },
  })
  children.add(child)
  function failed() {
    if (!stopping) log(service + '.exited')
    stop(1)
  }
  child.on('error', failed)
  child.once('close', () => {
    children.delete(child)
    failed()
  })
}

run('mcp', 'apps/mcp', ['--import', 'tsx', 'src/server.ts'])
run('web', 'apps/web', ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1'])
run('gateway', '.', ['gateway.mjs'])
