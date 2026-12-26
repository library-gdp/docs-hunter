import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { Pool } from 'pg'
import { client, publicAddress } from './clients'
import { hash, random, provision } from './common'
import { createAuth } from './index'
import { issuer } from './issuer'

const cfg = {
  issuer: 'https://docs.example',
  web: 'https://docs.example',
  mcp: 'https://docs.example/mcp',
}
const redirect = 'http://127.0.0.1:8912/callback'
const clientId = 'https://client.example/app.json'
const pg = process.env.TEST_DATABASE_URL

it('rejects private metadata hosts, mismatched client IDs and unlisted callbacks', async () => {
  for (const ip of [
    '127.0.0.1',
    '169.254.169.254',
    '192.168.1.1',
    '10.1.1.1',
    '::1',
    '::ffff:127.0.0.1',
    'fe80::1',
  ])
    expect(publicAddress(ip)).toBe(false)
  expect(publicAddress('8.8.8.8')).toBe(true)
  const metadata = async () => ({ client_id: clientId, redirect_uris: [redirect] })
  const db = new Pool()
  expect(await client(db, clientId, redirect, metadata)).toEqual({
    name: 'MCP',
    origin: 'https://client.example',
  })
  await expect(client(db, clientId + 'x', redirect, metadata)).rejects.toThrow()
  await expect(client(db, clientId, redirect + 'x', metadata)).rejects.toThrow()
  await db.end()
})

describe.skipIf(!pg)('OAuth and BFF against PostgreSQL', () => {
  const schema = 'auth_' + random().slice(0, 12).replaceAll('-', '_').toLowerCase()
  const db = new Pool({ connectionString: pg, options: '-c search_path=' + schema })
  const auth = createAuth(cfg, db)
  const app = issuer(db, cfg)
  const password = random()
  let user: string, registered: string
  beforeAll(async () => {
    await db.query('create schema ' + schema)
    await db.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'))
    user = await provision(db, 'tenant', 'reader', password)
    const res = await app.request('/register', {
      method: 'POST',
      body: JSON.stringify({
        client_name: '<Test>',
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'none',
      }),
    })
    expect(res.status).toBe(201)
    registered = (await res.json()).client_id
  })
  afterAll(async () => {
    await db.query('drop schema if exists ' + schema + ' cascade')
    await db.end()
  })

  function browser() {
    const jar = new Map<string, string>()
    async function request(path: string, form?: Record<string, string>, origin?: string) {
      const url = new URL(path, cfg.web)
      const headers = {
        cookie: Array.from(jar)
          .map(([k, v]) => k + '=' + v)
          .join('; '),
        origin: origin ?? url.origin,
      }
      const req = new Request(url, {
        headers,
        method: form ? 'POST' : 'GET',
        body: form && new URLSearchParams(form),
      })
      const res = url.pathname.startsWith('/auth/') ? await auth.bff(req) : await app.fetch(req)
      for (const entry of res.headers.getSetCookie()) {
        expect(entry).toMatch(/HttpOnly/i)
        expect(entry).toMatch(/Secure/i)
        expect(entry).toMatch(/SameSite=Lax/i)
        expect(entry).toMatch(/Path=\//i)
        const [k, v] = entry.split(';')[0].split('=')
        jar.set(k, v)
      }
      return res
    }
    async function authorize(url: string, secret = password, decision = 'allow') {
      const res = await request(url)
      const html = await res.text()
      const csrf = html.match(/name=csrf value="([^"]+)"/)?.[1]
      expect(csrf).toBeTruthy()
      const form = { username: 'reader', password: secret, decision, csrf: csrf! }
      const action = cfg.issuer + '/authorize'
      expect((await request(action, form, 'https://evil.example')).status).toBe(403)
      return request(action, form)
    }
    return { request, authorize, jar }
  }

  const location = (r: Response) => r.headers.get('location')!
  const bearer = (token: string) => 'Bearer ' + token
  async function mcp(b = browser()) {
    const verifier = random()
    const args = { client_id: registered, redirect_uri: redirect, resource: cfg.mcp }
    const uri =
      cfg.issuer +
      '/authorize?' +
      new URLSearchParams({
        ...args,
        state: random(),
        response_type: 'code',
        code_challenge: hash(verifier),
        code_challenge_method: 'S256',
      })
    async function approve() {
      const approved = await b.authorize(uri)
      const code = new URL(location(approved)).searchParams.get('code')!
      expect(code).toBeTruthy()
      return (override: Record<string, string> = {}) =>
        app.request('/token', {
          method: 'POST',
          body: new URLSearchParams({
            ...args,
            code,
            grant_type: 'authorization_code',
            code_verifier: verifier,
            ...override,
          }),
        })
    }
    return { approve, uri }
  }

  it('enforces approval, exact callback, single-use PKCE grant, resource and 2160-hour renewal', async () => {
    expect(auth.challenge().headers.get('WWW-Authenticate')).toContain(
      '/.well-known/oauth-protected-resource/mcp',
    )
    expect(await auth.metadata().json()).toMatchObject({
      resource: cfg.mcp,
      authorization_servers: [cfg.issuer],
    })
    const { approve, uri } = await mcp()
    expect((await app.request(uri + '&scope=read%20project:create')).status).toBe(400)
    expect((await browser().authorize(uri, 'wrong')).status).toBe(401)
    expect(location(await browser().authorize(uri, password, 'deny'))).toContain(
      'error=access_denied',
    )
    expect(
      (await app.request(uri.replace(encodeURIComponent(redirect), 'https://evil.example'))).status,
    ).toBe(400)
    const exchange = await approve()
    for (const [name, value] of Object.entries({
      code_verifier: random(),
      client_id: random(),
      resource: cfg.web + '/api',
      redirect_uri: 'https://evil.example',
    }))
      expect((await exchange({ [name]: value })).status).toBe(400)
    const response = await exchange()
    expect(response.status).toBe(200)
    expect((await exchange()).status).toBe(400)
    const token = bearer((await response.json()).access_token)
    expect(await auth.verify(token, 'web')).toBeNull()
    const identity = (await auth.verify(token, 'mcp'))!
    expect(identity).toMatchObject({ realm: 'tenant', userId: user, scopes: ['read', 'write'] })
    await db.query("update auth_tokens set expires=now()+interval '1 day' where id=$1", [
      identity.tokenId,
    ])
    await Promise.all([auth.touch(identity), auth.touch(identity)])
    const {
      rows: [row],
    } = await db.query('select expires,last_used from auth_tokens where id=$1', [identity.tokenId])
    expect(row.expires - row.last_used).toBeCloseTo(2160 * 3600000, -2)
    await db.query('update auth_tokens set expires=now() where id=$1', [identity.tokenId])
    await auth.touch(identity)
    expect(await auth.verify(token, 'mcp')).toBeNull()
  })

  async function web(b: ReturnType<typeof browser>) {
    const path = '/projects/p/documents/d/versions/v'
    const login = await b.request('/auth/login?next=' + path)
    const result = await b.authorize(location(login))
    const callback = location(result)
    expect((await b.request(callback.replace(/state=[^&]+/, 'state=other'))).status).toBe(403)
    expect(location(await b.request(callback))).toBe(cfg.web + path)
    expect((await b.request(callback)).status).toBe(403)
    return new Request(cfg.web, {
      headers: { cookie: '__Host-session=' + b.jar.get('__Host-session') },
    })
  }

  it('keeps web credentials server-side, caps idle extension and rejects expired sessions', async () => {
    const b = browser()
    expect((await b.request('/auth/login?next=//evil.example')).status).toBe(400)
    const req = await web(b)
    const session = (await auth.webSession(req))!
    expect(session.expiresInMs).toBeGreaterThan(0)
    expect(session.expiresInMs).toBeLessThanOrEqual(30 * 60 * 1000)
    const token = bearer(session.token)
    expect(await auth.verify(token, 'mcp')).toBeNull()
    const identity = (await auth.verify(token, 'web'))!
    expect(identity.scopes).toEqual(['read', 'project:create'])
    expect(identity.userId).toBe(user)
    await db.query(
      "update auth_tokens set issued=now()-interval '11 hours 59 minutes',expires=now()+interval '30 seconds' where id=$1",
      [identity.tokenId],
    )
    await auth.touch(identity)
    const {
      rows: [row],
    } = await db.query('select expires,issued from auth_tokens where id=$1', [identity.tokenId])
    expect(row.expires - row.issued).toBe(43200000)
    await db.query('update auth_tokens set expires=now() where id=$1', [identity.tokenId])
    expect(await auth.webSession(req)).toBeNull()
  })

  it('supports SSO denial, separate logout, selective and global revocation with CSRF', async () => {
    const b = browser()
    const req = await web(b)
    const { uri, approve } = await mcp(b)
    expect(location(await b.authorize(uri, password, 'deny'))).toContain('error=access_denied')
    const { csrf, token } = (await auth.webSession(req))!
    const issue = async () => bearer((await (await (await approve())()).json()).access_token)
    const first = await issue(),
      second = await issue()
    const identity = (await auth.verify(first, 'mcp'))!
    expect((await b.request('/auth/logout', { csrf: 'invalid' })).status).toBe(403)
    expect((await b.request('/auth/logout', { csrf })).status).toBe(303)
    expect(await auth.verify(bearer(token), 'web')).toBeNull()
    expect(await auth.verify(first, 'mcp')).toBeTruthy()
    const again = await web(b)
    const form = { csrf: (await auth.webSession(again))!.csrf, id: identity.tokenId }
    expect(await (await b.request('/auth/connections')).text()).toContain('&lt;Test&gt;')
    expect((await b.request('/auth/connections', form)).status).toBe(303)
    await auth.touch(identity)
    expect(await auth.verify(first, 'mcp')).toBeNull()
    expect(await auth.verify(second, 'mcp')).toBeTruthy()
    await b.request('/auth/connections', { ...form, id: 'all' })
    expect(await auth.verify(second, 'mcp')).toBeNull()
    expect(await auth.webSession(again)).toBeNull()
  })
})
