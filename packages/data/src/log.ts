// One bounded, ordered JSON record per event. Never serialize the caller's
// object: it can be a queue claim, a document receipt or an upstream error.
const levels = {
  'service.heartbeat': 'info',
  'document.accepted': 'info',
  'document.status': 'info',
  'mcp.rejected': 'warn',
  'mcp.failed': 'error',
  'gateway.response': 'info',
  'gateway.failed': 'error',
  'mcp.exited': 'error',
  'web.exited': 'error',
  'gateway.exited': 'error',
  'auth.cleanup_failed': 'error',
  'database.unavailable': 'error',
  'worker.start_failed': 'error',
  'worker.step_failed': 'error',
  'render.claimed': 'info',
  'render.dispatched': 'info',
  'render.dispatch_unknown': 'warn',
  'render.started': 'info',
  'render.timing': 'info',
  'render.ready': 'info',
  'render.retry': 'warn',
  'render.failed': 'error',
  'render.cleanup_failed': 'error',
  'render.session_failed': 'error',
  'render.observation_failed': 'error',
} as const

const codes = new Set([
  'INVALID_PROJECT', 'INVALID_INPUT', 'FORBIDDEN', 'TASK_NAME_CONFLICT',
  'CONTENT_TOO_LARGE', 'REQUEST_CONFLICT', 'RENDER_TIMEOUT', 'PROVIDER_UNAVAILABLE',
  'PROVIDER_REJECTED', 'INVALID_OUTPUT', 'UNSAFE_HTML', 'LEASE_EXPIRED',
  'CLEANUP_FAILED', 'CLEANUP_TIMEOUT',
])

// Diagnostic categories are internal. Never persist or forward vendor messages.
const reasons = [
  'DISPATCH_BUSY', 'CODEX_SETUP', 'CODEX_LOGIN', 'AUTH_REJECTED', 'RATE_LIMIT',
  'NETWORK_ERROR', 'MCP_START_FAILED', 'MCP_APPROVAL_REQUIRED', 'READ_FAILED', 'PUBLISH_FAILED',
  'TURN_FAILED', 'TURN_INCOMPLETE', 'NOT_PUBLISHED', 'DEADLINE',
] as const
export type FailureReason = typeof reasons[number]
export function failureReason(value: unknown): FailureReason | undefined {
  return reasons.find(reason => reason === value)
}

interface Fields {
  jobId?: string
  kind?: string
  state?: string
  provider?: string
  number?: number
  code?: string | null
  reason?: string | null
  waitMs?: number
  durationMs?: number
  openMs?: number
  runTurnMs?: number
  cleanupMs?: number
  status?: number
}

function milliseconds(ms?: number) {
  if (typeof ms === 'number' && Number.isFinite(ms)) return Math.max(0, Math.round(ms))
}

export function log(event: keyof typeof levels, fields: Fields = {}) {
  if (!Object.hasOwn(levels, event)) return
  const { jobId, kind, state, provider, number, code, waitMs, durationMs, status } = fields
  const level = levels[event]
  const line = JSON.stringify({
    level, event,
    jobId: typeof jobId === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(jobId) ? jobId : undefined,
    kind: kind === 'source' || kind === 'workflow' ? kind : undefined,
    state: state === 'queued' || state === 'rendering' || state === 'ready' || state === 'failed' ? state : undefined,
    provider: provider === 'codex' || provider === 'mock' ? provider : undefined,
    number: number && Number.isSafeInteger(number) && number > 0 ? number : undefined,
    code: code && codes.has(code) ? code : undefined,
    reason: failureReason(fields.reason),
    waitMs: milliseconds(waitMs),
    durationMs: milliseconds(durationMs),
    openMs: milliseconds(fields.openMs),
    runTurnMs: milliseconds(fields.runTurnMs),
    cleanupMs: milliseconds(fields.cleanupMs),
    status: status && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined,
  })
  if (level === 'info') console.info(line)
  else console.error(line)
}

// Only long-running service entrypoints start this, never a stdio MCP server.
export function startLogHeartbeat() {
  const beat = () => log('service.heartbeat')
  beat()
  return setInterval(beat, 60_000).unref()
}
