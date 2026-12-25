import { readFileSync } from 'node:fs'
import { createAuth, loadConfig } from '@hunter/auth'
import { DocumentService } from '@hunter/data'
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
  return {
    auth: createAuth(config, pool),
    data: new DocumentService(pool, config.web),
    pollMs,
  }
}

// Route bundles share one PostgreSQL pool, also during hot reload.
const runtime = globalThis as typeof globalThis & { hunter?: ReturnType<typeof createServer> }
export const server = () => (runtime.hunter ??= createServer())
