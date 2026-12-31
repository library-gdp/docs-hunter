import { log } from './log.ts'

const jobId = '550e8400-e29b-41d4-a716-446655440000'
const attempt = { jobId, provider: 'codex', number: 2 }
const service = process.argv[2]
log('service.heartbeat')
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
    log('render.ready', { ...attempt, jobId: '550e8400-e29b-41d4-a716-446655440001', durationMs: 180 })
    break
  default:
    // A valid event from a one-off container or unrelated service.
    log('worker.step_failed')
}
// Exercise live tailing separately from Docker history replay.
process.once('SIGUSR2', () => {
  const jobId = '550e8400-e29b-41d4-a716-446655440002'
  const claim = { jobId, provider: 'codex', number: 3 }
  const failure = { code: 'PROVIDER_UNAVAILABLE', reason: 'RATE_LIMIT' }
  if (service === 'app') {
    log('document.accepted', { jobId, kind: 'workflow' })
    log('document.status', { jobId, kind: 'workflow', state: 'failed', number: 3, ...failure })
  } else if (service === 'worker') {
    log('render.claimed', { ...claim, kind: 'workflow', waitMs: 120 })
    log('render.dispatched', claim)
  } else if (service === 'codex') {
    log('render.retry', { ...claim, number: 1, code: failure.code, reason: 'PUBLISH_FAILED', durationMs: 13578 })
    log('render.retry', { ...claim, number: 2, code: failure.code, reason: 'MCP_APPROVAL_REQUIRED', durationMs: 12149 })
    log('render.started', claim)
    log('render.session_failed', { ...claim, reason: failure.reason })
    log('render.failed', { ...claim, ...failure, durationMs: 370 })
  }
})
console.log('private text')
console.log('{"level":"info","event":"document.accepted","content":"private text"}')
console.log('{"level":"info","event":"document.status","kind":"private"}')
console.log('{"level":"info","event":"document.status","state":"private"}')
console.error('{"level":"error","event":"render.failed","reason":"PRIVATE"}')
console.error('{"level":"error","event":"mcp.failed","code":"PRIVATE"}')
console.error('{"level":"error","event":"unknown.event"}')
setInterval(() => {}, 60_000)
