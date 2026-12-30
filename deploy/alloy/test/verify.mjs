import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

const project = process.argv[2]
const replaced = process.argv[3] === 'replaced'
const total = replaced ? 8 : 6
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
const expected = {
  app: ['document.accepted', 'gateway.response'],
  worker: replaced ? ['render.claimed', 'render.claimed', 'render.dispatched', 'render.dispatched']
    : ['render.claimed', 'render.dispatched'],
  codex: ['render.failed', 'render.started'],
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
  assert.deepEqual(records.map(r => r.event).sort(), events)
  assert.doesNotMatch(JSON.stringify(records), /private/i)
  if (service === 'codex') assert.equal(records.find(r => r.level === 'error').code, 'UNSAFE_HTML')
}
query.searchParams.set('query', `{environment="test",project="${project}"} | json | jobId="550e8400-e29b-41d4-a716-446655440000"`)
const result = await (await fetch(query, { signal: AbortSignal.timeout(5000) })).json()
assert.equal(result.data.result.flatMap(s => s.values).length, total - 1)
console.log(`Verified three services, four labels, ${total} safe events and job lookup`)
