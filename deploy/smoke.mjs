import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const { SMOKE_MCP_URL, SMOKE_TOKEN, SMOKE_PROJECT } = process.env
const endpoint = new URL(SMOKE_MCP_URL)
assert(endpoint.protocol === 'https:' && SMOKE_TOKEN && SMOKE_PROJECT)

let id = 0
async function rpc(method, params) {
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: 'Bearer ' + SMOKE_TOKEN,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
  })
  assert(response.ok, method + ' returned ' + response.status)
  const { result } = await response.json()
  assert(result && !result.isError, method + ' failed')
  return result
}

async function tool(name, args) {
  return (await rpc('tools/call', { name, arguments: args })).structuredContent
}

const requestId = crypto.randomUUID()
const content = 'Deployment check ' + requestId
const receipt = await tool('upload_document', {
  project: SMOKE_PROJECT, requestId, title: 'Deployment check', format: 'text',
  source: { path: 'checks/deploy.txt', revision: requestId }, content,
})
const { jobId, versionId } = receipt
assert(jobId && versionId)
console.log('Submitted job', jobId)
for (;;) {
  const status = await tool('get_render_status', { jobId })
  assert.equal(status.versionId, versionId)
  if (status.status === 'ready') break
  assert(['queued', 'rendering'].includes(status.status), 'Render failed')
  await delay(3000)
}
const url = new URL(receipt.url)
assert.equal(url.protocol, 'https:')
assert(url.pathname.endsWith('/versions/' + versionId))
const web = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) })
assert(web.ok || [302, 303, 307].includes(web.status), 'Web version link failed')
for (const kind of ['raw', 'html']) {
  const uri = 'docs-hunter://' + url.pathname.slice(1) + '/' + kind
  const { contents } = await rpc('resources/read', { uri })
  const item = contents[0]
  assert.equal(item.uri, uri)
  if (kind === 'raw') assert(item.text === content)
  else assert(item.mimeType === 'text/html' && item.text.trim())
}
console.log('Verified version', versionId)
