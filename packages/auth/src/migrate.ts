import { readFileSync } from 'node:fs'
import { database } from './common'

const db = database()
try {
  await db.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'))
} finally {
  await db.end()
}
