import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { createAuth, provision } from '@hunter/auth'
import { DocumentService } from '@hunter/data'
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { Pool } from 'pg'
import { expect, it, vi } from 'vitest'
import { issuer } from '../../../packages/auth/src/issuer'
import { tokens } from '../../../packages/auth/src/tokens'
import { createMcp } from './app'

const cfg = {
  web: 'https://docs.example', issuer: 'https://auth.example',
  mcp: 'https://docs.example/mcp', port: 4000,
}
const clientMetadataUrl = 'https://client.example/app.json'
const redirectUrl = 'http://127.0.0.1:8912/callback'
const metadata = {
  client_id: clientMetadataUrl, client_name: 'Example Client',
  redirect_uris: [redirectUrl], token_endpoint_auth_method: 'none',
}

// Keep the issuer's URL, public-address and document checks in the request path.
vi.mock('node:dns/promises', () => ({
  lookup: async (host: string) => {
    if (host !== 'client.example') throw Error('Unexpected host')
    return { address: '8.8.8.8', family: 4 }
  },
}))
vi.mock('node:https', () => ({
  get(url: URL, _options: unknown, respond: (stream: Readable) => void) {
    if (url.href !== clientMetadataUrl) throw Error('Unexpected metadata URL')
    const response = Readable.from([Buffer.from(JSON.stringify(metadata))])
    respond(Object.assign(response, { statusCode: 200 }))
    return response
  },
}))

const pg = process.env.TEST_DATABASE_URL
it.skipIf(!pg)('connects via SDK HTTPS client metadata and S256 approval without registration', async () => {
  const schema = 'metadata_' + crypto.randomUUID().replaceAll('-', '')
  const db = new Pool({ connectionString: pg, options: '-c search_path=' + schema })
  const server = issuer(db, cfg, tokens(db, cfg))
  const auth = createAuth(cfg, db)
  const url = new URL(cfg.mcp)
  const mcp = createMcp(auth, new DocumentService(db, cfg.web), url, 1024)
  const sdk = new Client({ name: 'Example Client', version: '1' })
  const state = crypto.randomUUID()
  let client: OAuthClientInformationMixed | undefined
  let token: OAuthTokens | undefined
  let verifier: string
  let redirect: URL
  const authProvider: OAuthClientProvider = {
    redirectUrl, clientMetadataUrl,
    clientMetadata: { redirect_uris: [redirectUrl], token_endpoint_auth_method: 'none' },
    state: () => state,
    clientInformation: () => client,
    saveClientInformation(value) { client = value },
    tokens: () => token,
    saveTokens(value) { token = value },
    codeVerifier: () => verifier,
    saveCodeVerifier(value) { verifier = value },
    redirectToAuthorization(value) { redirect = value },
  }
  const transport = () => new StreamableHTTPClientTransport(url, {
    authProvider,
    async fetch(input, init) {
      const req = new Request(input, init)
      const target = new URL(req.url)
      if (target.origin === cfg.web) return mcp.fetch(req)
      if (target.origin === cfg.issuer && target.pathname !== '/register') return server.fetch(req)
      throw Error('Unexpected SDK request')
    },
  })
  try {
    await db.query('create schema ' + schema)
    await db.query(readFileSync(new URL('../../../packages/auth/src/schema.sql', import.meta.url), 'utf8'))
    const password = crypto.randomUUID()
    const userId = await provision(db, 'tenant', 'reader', password)
    const first = transport()
    await expect(sdk.connect(first)).rejects.toBeInstanceOf(UnauthorizedError)
    expect(redirect!.origin).toBe(cfg.issuer)
    expect(redirect!.searchParams.get('client_id')).toBe(clientMetadataUrl)
    expect(redirect!.searchParams.get('code_challenge_method')).toBe('S256')
    expect(redirect!.searchParams.get('resource')).toBe(cfg.mcp)

    const invalid = new URL(redirect!)
    invalid.searchParams.set('redirect_uri', redirectUrl + '-unlisted')
    const badCallback = await server.request(invalid)
    metadata.client_id = 'https://client.example/other.json'
    const mismatch = await server.request(redirect!)
    metadata.client_id = clientMetadataUrl
    for (const response of [badCallback, mismatch]) {
      expect(response.status).toBe(400)
      expect(response.headers.has('location')).toBe(false)
    }

    const consent = await server.request(redirect!)
    const html = await consent.text()
    expect(html).toContain(metadata.client_name)
    expect(html).toContain(new URL(clientMetadataUrl).origin)
    expect(token).toBeUndefined()
    const csrf = html.match(/name=csrf value="([^"]+)"/)![1]
    const approved = await server.request('/authorize', {
      method: 'POST',
      headers: { origin: cfg.issuer, cookie: consent.headers.get('set-cookie')!.split(';')[0] },
      body: new URLSearchParams({ csrf, username: 'reader', password, decision: 'allow' }),
    })
    expect(approved.status).toBe(303)
    const callback = new URL(approved.headers.get('location')!)
    expect(callback.origin + callback.pathname).toBe(redirectUrl)
    expect(callback.searchParams.get('state')).toBe(state)
    await first.finishAuth(callback.searchParams.get('code')!)
    expect(token!.access_token).toMatch(/^[\w-]{43}$/)
    expect(await auth.verify('Bearer ' + token!.access_token, 'mcp')).toMatchObject({ userId })
    await sdk.connect(transport())
    expect((await sdk.listTools()).tools.length).toBeGreaterThan(0)
  } finally {
    await sdk.close()
    await db.query('drop schema if exists ' + schema + ' cascade')
    await db.end()
  }
})
