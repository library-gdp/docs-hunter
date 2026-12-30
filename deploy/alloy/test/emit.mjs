import { log } from './log.ts'

const jobId = '550e8400-e29b-41d4-a716-446655440000'
const attempt = { jobId, provider: 'codex', number: 2 }
const service = process.argv[2]
switch (service) {
  case 'app':
    log('document.accepted', { jobId })
    log('gateway.response', { status: 200, durationMs: 7 })
    break
  case 'worker':
    log('render.claimed', { ...attempt, waitMs: 25 })
    log('render.dispatched', attempt)
    break
  case 'codex':
    log('render.started', attempt)
    log('render.failed', { ...attempt, code: 'UNSAFE_HTML', durationMs: 300 })
    break
  default:
    // A valid event from a one-off container or unrelated service.
    log('worker.step_failed')
}
console.log('private text')
console.log('{"level":"info","event":"document.accepted","content":"private text"}')
console.error('{"level":"error","event":"mcp.failed","code":"PRIVATE"}')
console.error('{"level":"error","event":"unknown.event"}')
setInterval(() => {}, 60_000)
