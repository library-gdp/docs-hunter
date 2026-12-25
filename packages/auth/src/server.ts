import { serve } from '@hono/node-server'
import { database, loadConfig } from './common'
import { issuer } from './issuer'
import { tokens } from './tokens'

const db = database()
const cfg = loadConfig()
const app = issuer(db, cfg, tokens(db, cfg))

async function expire() {
  for (const table of ['auth_flows', 'auth_codes', 'auth_logins'])
    await db.query(`delete from ${table} where expires<=now()`)
  await db.query('delete from auth_throttle where until_at<=now()')
}

setInterval(() => {
  expire().catch(() => console.error('AUTH_CLEANUP_FAILED'))
}, 60000).unref()
serve({ fetch: app.fetch, port: cfg.port })
