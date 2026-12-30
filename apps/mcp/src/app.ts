import type { createAuth } from '@hunter/auth'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { log } from '@hunter/data/log'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { protocol, type Documents } from './protocol'

type Auth = Pick<ReturnType<typeof createAuth>, 'verify' | 'challenge' | 'metadata' | 'touch'>

export function createMcp(auth: Auth, documents: Documents, resource: URL, maxContentBytes: number) {
  const app = new Hono()
  app.onError((_, c) => {
    log('mcp.failed')
    return c.body(null, 503)
  })
  app.get('/.well-known/oauth-protected-resource' + resource.pathname, () => auth.metadata())
  // A single UTF-8 byte can occupy six bytes as a JSON Unicode escape.
  const limit = bodyLimit({ maxSize: 6 * maxContentBytes + 65536 })
  app.all(resource.pathname, limit, async c => {
    const origin = c.req.header('Origin')
    if (origin && origin !== resource.origin) return c.body(null, 403)
    const identity = await auth.verify(c.req.header('Authorization') ?? null, 'mcp')
    if (!identity) return auth.challenge()
    if (c.req.method !== 'POST') return c.body(null, 405, { Allow: 'POST' })

    const parsedBody: unknown = await c.req.json().catch(() => null)
    if (Array.isArray(parsedBody)) return c.body(null, 400)
    let forbidden = false
    const server = protocol(documents, identity, () => { forbidden = true })
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, enableJsonResponse: true,
    })
    try {
      await server.connect(transport)
      const response = await transport.handleRequest(c.req.raw, { parsedBody })
      if (forbidden) return c.body(null, 403)
      // Stateless JSON mode returns 202 for notifications and 200 even for RPC errors.
      if (response.status === 200 && parsedBody && typeof parsedBody === 'object' &&
          'method' in parsedBody && parsedBody.method !== 'ping') {
        const { result } = await response.clone().json()
        if (result && !result.isError) await auth.touch(identity)
      }
      return response
    } finally {
      await server.close()
    }
  })
  return app
}
