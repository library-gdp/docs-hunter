import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { Pool } from 'pg'
import { expect, it } from 'vitest'

const url = process.env.TEST_DATABASE_URL
it.skipIf(!url)('bootstraps atomically and never resets credentials or restores revoked access', async () => {
  const schema = 'bootstrap_' + crypto.randomUUID().replaceAll('-', '')
  const options = '-c search_path=' + schema
  const db = new Pool({ connectionString: url, options })
  const credentials = { username: 'alice', password: 'secret-$"한글', project: 'initial' }
  function run(overrides = {}) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/bootstrap.ts'], {
      env: { ...process.env, DATABASE_URL: url, PGOPTIONS: options },
      input: JSON.stringify({ ...credentials, ...overrides }), encoding: 'utf8',
    })
    expect(result.stdout + result.stderr).not.toContain('secret-')
    return result.status
  }
  try {
    await db.query('CREATE SCHEMA ' + schema)
    await db.query(readFileSync('../../packages/auth/src/schema.sql', 'utf8'))
    await db.query(readFileSync('../../packages/data/migrations/1798156800000_documents.sql', 'utf8'))
    expect(run({ project: 'invalid/name' })).toBe(1)
    expect((await db.query('SELECT FROM auth_accounts')).rowCount).toBe(0)
    expect(run()).toBe(0)
    expect(run({ password: 'changed' })).toBe(1)
    expect(run({ username: 'other' })).toBe(1)
    expect(run()).toBe(0)
    expect((await db.query(`
      SELECT username, u.realm, p.name, can_read, can_write FROM auth_accounts u
      JOIN project_access a ON a.user_id=u.id::text JOIN projects p ON p.id=a.project_id AND p.realm=u.realm
    `)).rows).toEqual([{ username: 'alice', realm: 'team', name: 'initial', can_read: true, can_write: true }])
    await db.query('UPDATE project_access SET can_write=false')
    expect(run()).toBe(1)
    expect((await db.query('SELECT FROM project_access WHERE can_write')).rowCount).toBe(0)
  } finally {
    await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE')
    await db.end()
  }
}, 30000)
