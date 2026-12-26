import { argon2, createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Pool, type PoolClient } from 'pg'
import { parse } from 'yaml'
import { z } from 'zod'

const secure = z.url({ protocol: /^https$/ }).refine((s) => {
  const u = new URL(s)
  return !u.username && !u.password && !u.hash && !u.search
})
const origin = secure.refine((s) => s === new URL(s).origin)
const config = z.object({ web: origin }).transform(({ web }) => ({
  web,
  issuer: web,
  mcp: web + '/mcp',
}))
export type Config = z.infer<typeof config>

export function loadConfig(): Config {
  const doc = parse(readFileSync(process.env.CONFIG_PATH ?? 'docs-hunter.yaml', 'utf8'))
  return config.parse(doc.auth)
}

export function database() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL required')
  return new Pool({ connectionString: process.env.DATABASE_URL })
}

export const random = () => randomBytes(32).toString('base64url')
export const hash = (s: string) => createHash('sha256').update(s).digest('base64url')

export function passwordHash(message: string, nonce: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    argon2(
      'argon2id',
      { message, nonce, memory: 19456, passes: 2, parallelism: 1, tagLength: 32 },
      (err, value) => (err ? reject(err) : resolve(value)),
    )
  })
}

export async function provision(db: Pool | PoolClient, realm: string, username: string, password: string) {
  if (!realm?.trim() || !username?.trim() || !password)
    throw new Error('Missing account information')
  const salt = randomBytes(16)
  const result = await db.query(
    'insert into auth_accounts(realm, username, salt, password_hash) values($1,$2,$3,$4) returning id',
    [realm, username, salt, await passwordHash(password, salt)],
  )
  return result.rows[0].id as string
}

export async function authenticate(
  db: Pool | PoolClient,
  name: string,
  password: string,
): Promise<string | null> {
  const bucket = hash(name)
  const attempt = await db.query(
    `
    insert into auth_throttle values($1, now()+interval '5 minutes', 1)
    on conflict(bucket) do update set
      attempts = case when auth_throttle.until_at <= now() then 1 else auth_throttle.attempts+1 end,
      until_at = greatest(auth_throttle.until_at, case when auth_throttle.until_at <= now() then excluded.until_at end)
    returning attempts`,
    [bucket],
  )
  if (attempt.rows[0].attempts > 8) return null
  const {
    rows: [account],
  } = await db.query('select * from auth_accounts where username=$1', [name])
  const found = await passwordHash(password, account?.salt ?? randomBytes(16))
  if (!account || !timingSafeEqual(found, account.password_hash)) return null
  await db.query('delete from auth_throttle where bucket=$1', [bucket])
  return account.id
}
