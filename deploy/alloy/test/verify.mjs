import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

const project = process.argv[2]
const replaced = process.argv[3] === 'replaced'
const live = replaced || process.argv[3] === 'live'
const expected = {
  app: ['service.heartbeat', 'document.accepted', 'gateway.response'],
  worker: ['service.heartbeat', 'render.claimed', 'render.dispatched'],
  codex: ['service.heartbeat', 'render.failed', 'render.started', 'render.ready'],
}
if (replaced) expected.worker.push(...expected.worker)
if (live) {
  expected.app.push('document.accepted', 'document.status')
  expected.worker.push('render.claimed', 'render.dispatched')
  expected.codex.push('render.retry', 'render.retry', 'render.started', 'render.session_failed', 'render.failed')
}
const total = Object.values(expected).flat().length
const query = new URL('http://loki:3100/loki/api/v1/query_range')
query.searchParams.set('query', '{environment=~".+"}')
query.searchParams.set('since', '10m')
let streams
const deadline = Date.now() + 60_000
while (Date.now() < deadline) {
  const response = await fetch(query, { signal: AbortSignal.timeout(5000) }).catch(() => null)
  if (response?.ok) {
    streams = (await response.json()).data.result
    if (streams.flatMap(s => s.values).length >= total) break
  }
  await delay(1000)
}
// Query results can also include per-line metadata such as detected_level.
// The series endpoint reports the actual index labels.
const series = new URL('series', query)
series.searchParams.set('match[]', '{environment=~".+"}')
const { data } = await (await fetch(series, { signal: AbortSignal.timeout(5000) })).json()
assert.equal(data.length, 3, 'expected three Loki series')
assert.equal(streams?.flatMap(s => s.values).length, total)
for (const [service, events] of Object.entries(expected)) {
  const labels = data.find(s => s.service_name === service)
  assert.deepEqual(labels, { environment: 'test', project, service_name: service, host: 'test-host' })
  const values = streams.filter(s => s.stream.service_name === service).flatMap(s => s.values)
  const records = values.map(([, line]) => JSON.parse(line))
  assert.deepEqual(records.map(r => r.event).sort(), events.sort())
  assert.doesNotMatch(JSON.stringify(records), /private/i)
  if (service === 'codex') assert.ok(records.some(r => r.level === 'error' && r.code === 'UNSAFE_HTML'))
}
async function lookup(jobId) {
  query.searchParams.set('query', `{environment="test",project="${project}"} | json | jobId="${jobId}"`)
  const result = await (await fetch(query, { signal: AbortSignal.timeout(5000) })).json()
  return result.data.result.flatMap(s => s.values.map(([, line]) => JSON.parse(line)))
}
assert.equal((await lookup('550e8400-e29b-41d4-a716-446655440000')).length, replaced ? 7 : 5)
if (live) {
  const job = await lookup('550e8400-e29b-41d4-a716-446655440002')
  assert.equal(job.length, 9)
  const retries = job.filter(r => r.event === 'render.retry').sort((a, b) => a.number - b.number)
  assert.deepEqual(retries.map(r => r.reason), ['PUBLISH_FAILED', 'MCP_APPROVAL_REQUIRED'])
  const snapshot = job.find(r => r.event === 'document.status')
  assert.equal(snapshot.kind, 'workflow')
  assert.equal(snapshot.state, 'failed')
  for (const record of [snapshot, job.find(r => r.event === 'render.failed')]) {
    assert.equal(record.code, 'PROVIDER_UNAVAILABLE')
    assert.equal(record.reason, 'RATE_LIMIT')
    assert.equal(record.number, 3)
  }
}
console.log(`Verified three services, four labels, ${total} safe events and job lookup`)
