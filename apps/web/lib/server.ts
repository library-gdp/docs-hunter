import { readFileSync } from 'node:fs'
import { createAuth, loadConfig } from '@hunter/auth'
import { expireAuthRecords, issuer } from '@hunter/auth/issuer'
import { DocumentService } from '@hunter/data'
import { log } from '@hunter/data/log'
import { Pool } from 'pg'
import { parse } from 'yaml'
import { z } from 'zod'

function createServer() {
  const config = loadConfig()
  const pollMs = z
    .int()
    .positive()
    .max(2147483647)
    .parse(parse(readFileSync(process.env.CONFIG_PATH ?? 'docs-hunter.yaml', 'utf8')).web?.poll_ms)
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL required')
  const pool = new Pool({ connectionString: process.env.DATABASE_URL })
  const oauth = issuer(pool, config)
  const issuerHost = new URL(config.issuer).host
  setInterval(() => {
    expireAuthRecords(pool).catch(() => log('auth.cleanup_failed'))
  }, 60_000).unref()

  return {
    oauth: (request: Request) =>
      request.headers.get('host')?.toLowerCase() === issuerHost
        ? oauth.fetch(request)
        : new Response(null, { status: 404 }),
    webOrigin: config.web,
    auth: createAuth(config, pool),
    data: new DocumentService(pool, config.web),
    pollMs,
  }
}

// Route bundles share one PostgreSQL pool, also during hot reload.
const runtime = globalThis as typeof globalThis & { hunter?: ReturnType<typeof createServer> }
export const server = () => (runtime.hunter ??= createServer())
