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

function run(cwd, args) {
  const child = spawn(process.execPath, args, {
    cwd, stdio: 'inherit', env: { ...process.env, HOME: '/tmp' },
  })
  children.add(child)
  child.on('error', error => console.error(cwd, error.code))
  child.once('close', (code, signal) => {
    children.delete(child)
    if (!stopping) console.error(cwd, args.at(-1), 'exited', code, signal)
    stop(1)
  })
}

run('apps/auth-server', ['--import', 'tsx', 'src/server.ts'])
run('apps/mcp', ['--import', 'tsx', 'src/server.ts'])
run('apps/web', ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1'])
run('.', ['gateway.mjs'])
