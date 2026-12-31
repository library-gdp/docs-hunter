import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { createAuth, loadConfig } from '@hunter/auth'
import { DocumentService } from '@hunter/data'
import { startLogHeartbeat } from '@hunter/data/log'
import { Pool } from 'pg'
import { parse } from 'yaml'
import { z } from 'zod'
import { createMcp } from './app'

const cfg = loadConfig()
const doc = parse(readFileSync(process.env.CONFIG_PATH ?? 'docs-hunter.yaml', 'utf8'))
const { port, max_content_bytes } = z.object({
  port: z.int().positive().max(65535),
  max_content_bytes: z.int().positive(),
}).parse(doc.mcp)

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL required')
const db = new Pool({ connectionString: process.env.DATABASE_URL })
const documents = new DocumentService(db, cfg.web, max_content_bytes)
const app = createMcp(createAuth(cfg, db), documents, new URL(cfg.mcp), max_content_bytes)
serve({ fetch: app.fetch, port })
startLogHeartbeat()
