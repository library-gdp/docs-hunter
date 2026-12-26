import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { cookie, esc, page, secureHeaders } from './browser'
import { database, hash, loadConfig, random } from './common'
import { tokens } from './tokens'

export type { Identity } from './tokens'
export { authenticate, provision, loadConfig } from './common'

export function createAuth(cfg = loadConfig(), db = database()) {
  const api = tokens(db, cfg)
  const app = new Hono()
  const sid = '__Host-session'
  const redirectUri = cfg.web + '/auth/callback'

  app.use('*', async (c, next) => {
    secureHeaders(c)
    await next()
  })
  app.onError((_, c) => c.text('인증 서비스를 사용할 수 없습니다.', 503))

  app.get('/auth/login', async (c) => {
    const next = new URL(c.req.query('next') ?? '/', cfg.web)
    if (next.origin !== cfg.web || next.username || next.password) return c.text('잘못된 경로', 400)
    const state = random(),
      verifier = random(),
      browser = random()
    await db.query('insert into auth_flows(id,payload) values ($1,$2)', [
      hash(browser),
      { state, verifier, next: next.href },
    ])
    cookie(c, '__Host-state', browser)
    const query = new URLSearchParams({
      client_id: 'web',
      redirect_uri: redirectUri,
      scope: 'read project:create',
      resource: api.resources.web,
      response_type: 'code',
      code_challenge_method: 'S256',
      state,
      code_challenge: hash(verifier),
    })
    return c.redirect(cfg.issuer + '/authorize?' + query)
  })

  app.get('/auth/callback', async (c) => {
    const {
      rows: [flow],
    } = await db.query(
      `
      delete from auth_flows where id=$1 and payload->>'state'=$2 and expires>now() returning payload`,
      [hash(getCookie(c, '__Host-state') ?? ''), c.req.query('state')],
    )
    if (!flow) return c.text('잘못된 로그인 요청', 403)
    cookie(c, '__Host-state', '')
    const result = await api.exchange(
      new URLSearchParams({
        code: c.req.query('code') ?? '',
        grant_type: 'authorization_code',
        code_verifier: flow.payload.verifier,
        client_id: 'web',
        resource: api.resources.web,
        redirect_uri: redirectUri,
      }),
      'web',
    )
    if (!result?.sid) return c.text('로그인 취소 또는 코드 만료', 401)
    await db.query(
      'update auth_tokens set revoked=now() where session_hash=$1 and revoked is null',
      [hash(getCookie(c, sid) ?? '')],
    )
    cookie(c, sid, result.sid)
    return c.redirect(flow.payload.next)
  })

  app.get('/auth/connections', async (c) => {
    const session = await api.session(getCookie(c, sid) ?? '')
    if (!session) return c.redirect('/auth/login?next=/auth/connections')
    const { rows } = await db.query(
      `
      select id,client_name,client_id,scopes,last_used from auth_tokens where account=$1
      and target='mcp' and revoked is null and expires>now() order by issued desc`,
      [session.account],
    )
    const csrf = `<input type=hidden name=csrf value="${session.csrf}">`
    return page(
      c,
      '연결 관리',
      `<a href="/">문서로 돌아가기</a>
      <form method=post>${csrf}
      ${
        rows
          .map(
            (row) => `<section><strong>${esc(row.client_name)}</strong><br>${esc(row.client_id)}
        <br>승인 권한 · ${esc(row.scopes.join(', '))}
        <br>마지막 사용 · ${row.last_used?.toISOString() ?? '사용 전'}<br>
        <button name=id value="${row.id}">연결 해제</button></section>`,
          )
          .join('') || '<p>연결된 MCP가 없습니다.</p>'
      }
      <button name=id value=all>모든 연결 해제 및 로그아웃</button></form>
      <form method=post action=/auth/logout>${csrf}<button>웹 로그아웃</button></form>`,
    )
  })

  app.on('POST', ['/auth/logout', '/auth/connections'], async (c) => {
    const browser = getCookie(c, sid) ?? ''
    const session = await api.session(browser)
    const form = new URLSearchParams(await c.req.text())
    if (!session || c.req.header('Origin') !== cfg.web || form.get('csrf') !== session.csrf)
      return c.text('Forbidden', 403)
    const logout = c.req.path === '/auth/logout'
    if (!logout && form.get('id') !== 'all') {
      await db.query(
        `update auth_tokens set revoked=now() where id=$1 and account=$2
        and target='mcp' and revoked is null`,
        [form.get('id'), session.account],
      )
      return c.redirect('/auth/connections', 303)
    }
    const tx = await db.connect()
    try {
      await tx.query('begin')
      await tx.query('delete from auth_logins where account=$1 and ($2::text is null or id=$2)', [
        session.account,
        logout ? session.login : null,
      ])
      await tx.query(
        `update auth_tokens set revoked=now() where account=$1
        and ($2::text is null or session_hash=$2) and revoked is null`,
        [session.account, logout ? hash(browser) : null],
      )
      await tx.query('commit')
    } catch (error) {
      await tx.query('rollback')
      throw error
    } finally {
      tx.release()
    }
    cookie(c, sid, '')
    return c.redirect('/', 303)
  })

  return {
    verify: api.verify,
    touch: api.touch,
    bff: async (req: Request) => app.fetch(req),
    webSession: async (req: Request) => {
      const id = req.headers
        .get('cookie')
        ?.match(/(?:^|;\s*)__Host-session=([\w-]{43})(?:;|$)/)?.[1]
      const session = await api.session(id ?? '')
      return session ? { token: session.token, csrf: session.csrf, expiresInMs: session.expiresInMs } : null
    },
    challenge: () =>
      new Response(null, {
        status: 401,
        headers: {
          'WWW-Authenticate': `Bearer resource_metadata="${new URL(cfg.mcp).origin}/.well-known/oauth-protected-resource${new URL(cfg.mcp).pathname}"`,
        },
      }),
    metadata: () =>
      Response.json({
        resource: cfg.mcp,
        authorization_servers: [cfg.issuer],
        scopes_supported: ['read', 'write'],
        bearer_methods_supported: ['header'],
      }),
  }
}
