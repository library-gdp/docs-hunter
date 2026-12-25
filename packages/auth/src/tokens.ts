import { createHmac } from 'node:crypto'
import type { Pool } from 'pg'
import { type Config, hash, random } from './common'

export type Target = 'web' | 'mcp'
export interface Identity {
  userId: string
  realm: string
  scopes: string[]
  tokenId: string
}
export interface Grant {
  client_id: string
  redirect_uri: string
  code_challenge: string
  resource: string
  scopes: string[]
  name: string
  origin: string
  state: string
}

function webToken(key: string, session: string) {
  return createHmac('sha256', key).update(session).digest('base64url')
}

export function tokens(db: Pool, cfg: Config) {
  const resources = { web: cfg.web + '/api', mcp: cfg.mcp }

  async function verify(authorization: string | null, target: Target): Promise<Identity | null> {
    const token = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1]
    if (!token) return null
    const { rows } = await db.query(
      `
      select t.account as "userId", a.realm, t.scopes, t.id as "tokenId"
      from auth_tokens t join auth_accounts a on a.id=t.account where
      t.hash=$1 and t.target=$2 and t.resource=$3 and t.revoked is null and t.expires>clock_timestamp()`,
      [hash(token), target, resources[target]],
    )
    return rows[0] ?? null
  }

  async function touch(identity: Identity) {
    await db.query(
      `
      update auth_tokens set last_used=greatest(clock_timestamp(),last_used),
        expires=greatest(expires, case when target='mcp' then clock_timestamp()+interval '2160 hours'
          else least(issued+interval '12 hours',clock_timestamp()+interval '30 minutes') end)
      where id=$1 and revoked is null and expires>clock_timestamp()`,
      [identity.tokenId],
    )
  }

  async function session(id: string) {
    if (!id) return null
    const {
      rows: [row],
    } = await db.query(
      `
      select session_key, csrf, account, login,
        greatest(0, floor(extract(epoch from expires - clock_timestamp()) * 1000))::int as remaining
      from auth_tokens where target='web' and resource=$1
      and session_hash=$2 and revoked is null and expires>clock_timestamp()`,
      [resources.web, hash(id)],
    )
    return row
      ? {
          token: webToken(row.session_key, id),
          csrf: row.csrf as string,
          expiresInMs: row.remaining as number,
          account: row.account as string,
          login: row.login as string,
        }
      : null
  }

  async function exchange(params: URLSearchParams, target: Target) {
    const verifier = params.get('code_verifier') ?? ''
    if (
      params.get('grant_type') !== 'authorization_code' ||
      !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
      params.get('resource') !== resources[target] ||
      (params.get('client_id') === 'web') !== (target === 'web')
    )
      return null

    const sid = target === 'web' ? random() : null
    const key = sid ? random() : null
    const token = sid && key ? webToken(key, sid) : random()
    const {
      rows: [row],
    } = await db.query(
      `
      with redeemed as (
        delete from auth_codes c using auth_logins l
        where c.hash=$1 and c.login=l.id and c.expires>now() and l.expires>now()
        and c.grant_data->>'client_id'=$2 and c.grant_data->>'redirect_uri'=$3
        and c.grant_data->>'code_challenge'=$4 and c.grant_data->>'resource'=$5
        returning l.account, c.login, c.grant_data
      )
      insert into auth_tokens(hash,account,login,client_id,client_name,target,resource,scopes,
        expires,session_hash,session_key,csrf)
      select $6,account,login,$2,grant_data->>'name',$7,$5,
        array(select jsonb_array_elements_text(grant_data->'scopes')),
        now()+case when $7='web' then interval '30 minutes' else interval '2160 hours' end,$8,$9,$10
      from redeemed returning scopes`,
      [
        hash(params.get('code') ?? ''),
        params.get('client_id'),
        params.get('redirect_uri'),
        hash(verifier),
        params.get('resource'),
        hash(token),
        target,
        sid && hash(sid),
        key,
        sid && random(),
      ],
    )
    return row ? { sid, token, scope: row.scopes.join(' ') } : null
  }

  return { verify, touch, session, exchange, resources }
}
export type Tokens = ReturnType<typeof tokens>
