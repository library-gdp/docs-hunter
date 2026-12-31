import { afterEach, expect, it, vi } from 'vitest'
import { log, startLogHeartbeat } from '../src/log'

afterEach(() => { vi.restoreAllMocks() })

it('writes a single bounded JSON record even when given a full queue claim', () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const claim = {
    jobId: crypto.randomUUID(), provider: 'codex', number: 2, waitMs: 13.71,
    id: crypto.randomUUID(), project_id: 'private', directory_path: ['private'],
    requestId: 'private', renderPrompt: 'private', rawRef: 'private', content: 'private',
    html: 'private', token: 'private', error: Error('postgres://private'),
  }
  log('render.claimed', claim)
  expect(info).toHaveBeenCalledExactlyOnceWith(JSON.stringify({
    level: 'info', event: 'render.claimed', jobId: claim.jobId, provider: 'codex', number: 2, waitMs: 14,
  }))
})

it('rejects unknown codes, provider names and non-server identifiers', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  log('render.failed', {
    jobId: 'secret', provider: 'secret', code: 'SECRET', durationMs: NaN, number: -1, status: 123456,
    reason: 'secret', state: 'secret', kind: 'secret',
  })
  expect(error).toHaveBeenCalledExactlyOnceWith('{"level":"error","event":"render.failed"}')
})

it('emits a bounded heartbeat even when no job runs and lets the process exit', () => {
  vi.useFakeTimers()
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    const timer = startLogHeartbeat()
    expect(timer.hasRef()).toBe(false)
    expect(info).toHaveBeenCalledExactlyOnceWith('{"level":"info","event":"service.heartbeat"}')
    vi.advanceTimersByTime(60_000)
    expect(info).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})
