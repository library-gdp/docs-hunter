import { lookup } from 'node:dns/promises'
import { get } from 'node:https'
import ipaddr from 'ipaddr.js'
import type { Pool } from 'pg'
import { z } from 'zod'
import { random } from './common'

function callback(value: string) {
  const url = new URL(value)
  if (url.username || url.password || value.includes('#')) return false
  return (
    url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))
  )
}

const metadata = z.object({
  client_name: z.string().trim().min(1).max(128).default('MCP'),
  redirect_uris: z.array(z.url().refine(callback)).min(1).max(32),
  token_endpoint_auth_method: z.literal('none').default('none'),
})

export async function register(db: Pool, input: unknown) {
  const result = { ...metadata.parse(input), client_id: random() }
  await db.query('insert into auth_clients values($1,$2)', [result.client_id, result])
  return result
}

export function publicAddress(address: string) {
  return ipaddr.parse(address).range() === 'unicast'
}

// Resolve once and pin the connection. Never follow redirects or use a proxy.
async function download(clientId: string) {
  const url = new URL(clientId)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.pathname === '/')
    throw new Error('invalid client identifier')
  const { address, family } = await lookup(url.hostname.replace(/^\[|\]$/g, ''))
  if (!publicAddress(address)) throw new Error('invalid client host')
  const data = await new Promise<string>((resolve, reject) => {
    get(
      url,
      {
        agent: false,
        family,
        signal: AbortSignal.timeout(5000),
        lookup: (_host, _options, done) => done(null, address, family),
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.destroy()
          reject(new Error('metadata unavailable'))
          return
        }
        const chunks: Buffer[] = []
        let bytes = 0
        res.on('error', reject)
        res.on('data', (chunk) => {
          bytes += chunk.length
          if (bytes > 65536) res.destroy(new Error('metadata too large'))
          else chunks.push(chunk)
        })
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      },
    ).on('error', reject)
  })
  return JSON.parse(data)
}

export async function client(db: Pool, id: string, redirect: string, downloadMetadata = download) {
  const remote = id.startsWith('https://')
  const info = remote
    ? await downloadMetadata(id)
    : (await db.query('select metadata from auth_clients where id=$1', [id])).rows[0]?.metadata
  if (!info || info.client_id !== id) throw new Error('invalid_client')
  const parsed = metadata.parse(info)
  if (!parsed.redirect_uris.includes(redirect)) throw new Error('invalid_redirect_uri')
  return {
    name: parsed.client_name,
    origin: remote ? new URL(id).origin : new URL(redirect).origin,
  }
}
