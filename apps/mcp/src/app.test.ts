import { once } from 'node:events'
import { serve } from '@hono/node-server'
import { createAuth } from '@hunter/auth'
import { DataError, DocumentService, type Version } from '@hunter/data'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Pool } from 'pg'
import { expect, it, vi } from 'vitest'
import { createMcp } from './app'
import project from '../../../package.json' with { type: 'json' }

const cfg = {
  web: 'https://docs.example', issuer: 'https://docs.example',
  mcp: 'https://docs.example/mcp',
}
const identity = { userId: 'user', realm: 'test', scopes: ['read'], tokenId: 'token' }

function fixture() {
  const pool = new Pool()
  const auth = createAuth(cfg, pool)
  const verify = vi.spyOn(auth, 'verify').mockResolvedValue(identity)
  const touch = vi.spyOn(auth, 'touch').mockResolvedValue(undefined)
  const documents = new DocumentService(pool, cfg.web)
  const app = createMcp(auth, documents, new URL(cfg.mcp), 1024)
  return { app, documents, verify, touch }
}

it('advertises OAuth metadata and rejects unauthenticated requests and foreign origins', async () => {
  const { app, verify, touch } = fixture()
  verify.mockResolvedValue(null)
  const response = await app.request('/mcp')
  expect(response.status).toBe(401)
  const path = '/.well-known/oauth-protected-resource/mcp'
  expect(response.headers.get('WWW-Authenticate')).toContain(cfg.web + path)
  expect(await (await app.request(path)).json()).toMatchObject({
    resource: cfg.mcp, authorization_servers: [cfg.issuer],
  })
  expect((await app.request('/mcp', { headers: { Origin: 'https://foreign.example' } })).status).toBe(403)
  expect(touch).not.toHaveBeenCalled()
})

it('serves an SDK client over HTTP and extends only successful authenticated requests', async () => {
  const { app, documents, verify, touch } = fixture()
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  const client = new Client({ name: 'test', version: '1' })
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('No port')
    const url = new URL('http://127.0.0.1:' + address.port + '/mcp')
    await client.connect(new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: 'Bearer test' } },
    }))
    expect(verify).toHaveBeenCalledWith('Bearer test', 'mcp')
    expect(client.getServerVersion()).toMatchObject({ name: 'docs-hunter', version: project.version })
    expect(client.getServerCapabilities()).toMatchObject({ tools: {}, prompts: {}, resources: {} })
    await client.ping()
    expect(touch).toHaveBeenCalledTimes(1)
    const { tools } = await client.listTools()
    expect(tools).toHaveLength(6)
    expect(tools.every(tool => tool.inputSchema.additionalProperties === false)).toBe(true)
    for (const tool of tools.filter(tool => tool.name !== 'get_render_status')) {
      expect(tool.inputSchema.properties?.project).toMatchObject({
        description: expect.stringMatching(/docs-hunter:\/\/projects.*프로젝트 이름.*대소문자.*projectId/),
      })
    }
    expect((await client.listResources()).resources[0].uri).toBe('docs-hunter://projects')
    expect((await client.listResourceTemplates()).resourceTemplates).toHaveLength(2)
    expect((await client.listPrompts()).prompts).toHaveLength(2)
    const args = { project: 'example', path: 'docs/a.md', revision: 'abc' }
    const prompt = await client.getPrompt({ name: 'prepare_source_upload', arguments: args })
    expect(prompt.messages[0].content).toMatchObject({ text: expect.stringContaining(args.path) })
    const runs = vi.spyOn(documents, 'list_workflow_runs').mockResolvedValue({ runs: [] })
    const params = { name: 'list_workflow_runs', arguments: { project: 'example' } }
    expect((await client.callTool(params)).structuredContent).toEqual({ runs: [] })
    expect(runs).toHaveBeenCalledWith(identity, params.arguments)
    expect(touch).toHaveBeenCalledTimes(7)
    touch.mockClear()

    await expect(client.getPrompt({ name: 'prepare_workflow_upload', arguments: args })).rejects.toThrow()
    const upload = { requestId: 'id', project: 'example', title: 'Title', format: 'text',
      content: 'Hello', source: { path: 'file.txt', revision: 'abc' }, runId: 'other' }
    expect(await client.callTool({ name: 'upload_document', arguments: upload })).toMatchObject({
      isError: true, content: [{ text: 'INVALID_INPUT' }],
    })
    await expect(client.callTool({ name: 'constructor' })).rejects.toThrow()
    runs.mockRejectedValueOnce(new DataError('FORBIDDEN', 403))
    await expect(client.callTool(params)).rejects.toMatchObject({ code: 403 })
    expect(touch).not.toHaveBeenCalled()

    const jobId = crypto.randomUUID()
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const uploadTool = vi.spyOn(documents, 'upload_document').mockResolvedValueOnce({
        projectId: 'p', documentId: 'd', versionId: 'v', jobId, kind: 'source', status: 'queued',
        directoryPath: ['private'], url: 'https://docs.example/private',
      }).mockRejectedValueOnce(Error('postgres://private'))
      const call = () => client.callTool({ name: 'upload_document', arguments: { ...upload, requestId: 'private' } })
      await call()
      await expect(call()).rejects.toThrow()
      expect(uploadTool).toHaveBeenCalledTimes(2)
      expect(info).toHaveBeenCalledExactlyOnceWith(JSON.stringify({
        level: 'info', event: 'document.accepted', jobId, kind: 'source',
      }))
      expect(error).toHaveBeenCalledExactlyOnceWith('{"level":"error","event":"mcp.failed"}')
    } finally {
      info.mockRestore()
      error.mockRestore()
      touch.mockClear()
    }

    const version = { status: 'failed', format: 'markdown', content: '# text\n', html: 'hidden' }
    const read = vi.spyOn(documents, 'version').mockResolvedValue(version as Version)
    const base = 'docs-hunter://projects/p/documents/d/versions/v/'
    await expect(client.readResource({ uri: base + 'html' })).rejects.toMatchObject({ code: -32002 })
    expect(touch).not.toHaveBeenCalled()
    const raw = await client.readResource({ uri: base + 'raw' })
    expect(raw.contents[0]).toMatchObject({ text: version.content, mimeType: 'text/markdown' })
    expect(read).toHaveBeenCalledWith(identity, { projectId: 'p', documentId: 'd', versionId: 'v' })
    verify.mockResolvedValue(null)
    await expect(client.listPrompts()).rejects.toMatchObject({ code: 401 })
    expect(touch).toHaveBeenCalledTimes(1)
  } finally {
    await client.close()
    server.close()
  }
})
