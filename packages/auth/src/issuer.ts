import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import type { Pool } from 'pg'
import { authenticate, type Config, hash, random } from './common'
import { client, register } from './clients'
import { cookie, esc, page, secureHeaders } from './browser'
import { type Grant, tokens } from './tokens'

export async function expireAuthRecords(db: Pool) {
  for (const table of ['auth_flows', 'auth_codes', 'auth_logins'])
    await db.query(`delete from ${table} where expires<=now()`)
  await db.query('delete from auth_throttle where until_at<=now()')
}

export function issuer(db: Pool, cfg: Config) {
  const api = tokens(db, cfg)
  const app = new Hono()
  app.use(
    '*',
    async (c, next) => {
      secureHeaders(c)
      await next()
    },
    bodyLimit({ maxSize: 65536 }),
  )
  app.onError((_, c) => c.json({ error: 'invalid_request' }, 400))
  app.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer: cfg.issuer,
      authorization_endpoint: cfg.issuer + '/authorize',
      token_endpoint: cfg.issuer + '/token',
      registration_endpoint: cfg.issuer + '/register',
      client_id_metadata_document_supported: true,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['read', 'write', 'project:create'],
    }),
  )
  app.post('/register', async (c) => c.json(await register(db, await c.req.json()), 201))
  app.post('/token', async (c) => {
    const token = await api.exchange(new URLSearchParams(await c.req.text()), 'mcp')
    if (!token) return c.json({ error: 'invalid_grant' }, 400)
    return c.json({
      access_token: token.token,
      token_type: 'Bearer',
      expires_in: 2160 * 3600,
      scope: token.scope,
    })
  })

  app.get('/authorize', async (c) => {
    const {
      client_id,
      redirect_uri,
      resource,
      scope,
      code_challenge,
      state,
      response_type,
      code_challenge_method,
    } = c.req.query()
    const web = client_id === 'web'
    const scopes = (scope ?? (web ? 'read' : 'read write')).split(' ')
    if (
      !state ||
      !client_id ||
      !redirect_uri ||
      response_type !== 'code' ||
      code_challenge_method !== 'S256' ||
      !code_challenge ||
      !/^[\w-]{43}$/.test(code_challenge) ||
      resource !== (web ? api.resources.web : api.resources.mcp) ||
      scopes.some((s) => s !== 'read' && s !== (web ? 'project:create' : 'write')) ||
      (web && redirect_uri !== cfg.web + '/auth/callback')
    ) {
      return c.text('클라이언트 설정, 대상 API와 PKCE를 확인하세요.', 400)
    }
    const details = web
      ? { name: 'docs-hunter', origin: cfg.web }
      : await client(db, client_id, redirect_uri)
    const grant: Grant = {
      client_id,
      redirect_uri,
      resource,
      scopes,
      code_challenge,
      state,
      ...details,
    }
    const login = hash(getCookie(c, '__Host-login') ?? '')
    const {
      rows: [account],
    } = await db.query(
      `select a.username from auth_logins l
        join auth_accounts a on a.id=l.account where l.id=$1 and l.expires>now()`,
      [login],
    )
    const flow = random(),
      csrf = random()
    await db.query('insert into auth_flows(id,payload) values ($1,$2)', [
      hash(flow),
      { grant, csrf, login: account ? login : null },
    ])
    cookie(c, '__Host-flow', flow)
    const accountFields = account
      ? `<p>계정 · ${esc(account.username)}</p>`
      : '<label>사용자 이름<input name=username required autocomplete=username></label>' +
        '<label>비밀번호<input type=password name=password required autocomplete=current-password></label>'
    const clientInfo = web
      ? ''
      : `<section><strong>${esc(details.name)}</strong><br>
      ${esc(details.origin)}<p>요청 권한 · ${scopes.map((s) => (s === 'read' ? '읽기' : '쓰기')).join(', ')}</p></section>`
    return page(
      c,
      web ? '로그인' : 'MCP 연결 승인',
      `
      <form method=post action=/authorize><input type=hidden name=csrf value="${csrf}">
      ${accountFields}${clientInfo}
      <button name=decision value=allow>${web ? '로그인' : account ? '승인' : '로그인 및 승인'}</button>
      <button name=decision value=deny formnovalidate>취소</button></form>`,
    )
  })

  app.post('/authorize', async (c) => {
    if (c.req.header('Origin') !== cfg.issuer) return c.text('Forbidden', 403)
    const form = new URLSearchParams(await c.req.text())
    const {
      rows: [flow],
    } = await db.query(
      `
      delete from auth_flows where id=$1 and payload->>'csrf'=$2 and expires>now() returning payload`,
      [hash(getCookie(c, '__Host-flow') ?? ''), form.get('csrf')],
    )
    if (!flow) return c.text('만료되었거나 잘못된 요청입니다.', 403)
    cookie(c, '__Host-flow', '')
    const grant: Grant = flow.payload.grant
    const url = new URL(grant.redirect_uri)
    url.searchParams.set('state', grant.state)
    if (form.get('decision') !== 'allow') {
      url.searchParams.set('error', 'access_denied')
      return c.redirect(url.href, 303)
    }
    let login = flow.payload.login
    if (!login) {
      const account = await authenticate(db, form.get('username') ?? '', form.get('password') ?? '')
      if (!account) return c.text('로그인에 실패했습니다. 다시 연결해 주세요.', 401)
      const id = random()
      login = hash(id)
      await db.query('insert into auth_logins(id,account) values($1,$2)', [login, account])
      cookie(c, '__Host-login', id)
    } else if (hash(getCookie(c, '__Host-login') ?? '') !== login) {
      return c.text('Forbidden', 403)
    }
    const code = random()
    const result = await db.query(
      `
      insert into auth_codes(hash,login,grant_data)
      select $1,id,$3 from auth_logins where id=$2 and expires>now()`,
      [hash(code), login, grant],
    )
    if (!result.rowCount) return c.text('Unauthorized', 401)
    url.searchParams.set('code', code)
    return c.redirect(url.href, 303)
  })
  return app
}
