import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { runner } from 'node-pg-migrate'
import { Client } from 'pg'
import { expect, it, vi } from 'vitest'
import { reference } from '../src/files.js'

it.skipIf(!process.env.TEST_DATABASE_URL)('checks the original DB bodies against migrated files across batches', async () => {
  const schema = 'cutover_' + randomUUID().replaceAll('-', '')
  const root = await mkdtemp(join(tmpdir(), 'cutover-'))
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL, options: '-c search_path=' + schema })
  const migrate = (dir = 'migrations', migrationsTable = 'data_migrations') => runner({
    dbClient: db, schema, dir, migrationsTable,
    direction: 'up', count: 1, singleTransaction: true, noLock: true, log: () => {},
  })
  const check = async (phase: string) => (await promisify(execFile)(process.execPath, ['src/volume-check.mjs', phase], {
    env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
  })).stdout.trim()
  await db.connect()
  vi.stubEnv('DOCUMENT_ROOT', root)
  try {
    await db.query('CREATE SCHEMA ' + schema)
    await migrate()
    await migrate('../../apps/worker/migrations', 'worker_migrations')
    await db.query(`
      INSERT INTO projects(realm,name) VALUES('team','demo');
      INSERT INTO workflow_runs SELECT id,'1','task' FROM projects;
      INSERT INTO documents(project_id,kind,path) SELECT id,'source','docs/a.md' FROM projects;
      INSERT INTO documents(project_id,kind,run_id) SELECT id,'workflow','1' FROM projects;
      INSERT INTO versions(document_id,seq,title,content,format,html,directory_path)
        SELECT d.id,s,'제목',kind||s,'text',CASE WHEN s<10 THEN '<p>'||kind||s||'</p>' END,ARRAY['문서']
        FROM documents d CROSS JOIN generate_series(1,10) s;
      INSERT INTO jobs(version_id,status,attempt,user_id,realm,request_id,fingerprint)
        SELECT id,CASE WHEN html IS NULL THEN 'queued' ELSE 'ready' END,2,'user','team',id::text,'test' FROM versions;
    `)
    await expect(check('preflight')).rejects.toThrow(/Drain queued/)
    await db.query("UPDATE jobs SET status='failed' WHERE status='queued'")
    await db.query(`INSERT INTO render_attempts(job_id,number,provider,cleanup_at)
      SELECT id,2,'codex',now() FROM jobs LIMIT 1`)
    await expect(check('before')).rejects.toThrow(/pending cleanup/)
    await db.query('UPDATE render_attempts SET cleanup_at=NULL')
    expect(Number(await check('preflight'))).toBeGreaterThan(0)
    const before = await check('before')
    await migrate()
    expect(await check('after')).toBe(before)
    await expect(check('preflight')).rejects.toThrow(/already applied/)
    const { rows: [row] } = await db.query(`
      SELECT project_id,kind,directory_path,version_id,attempt FROM versions v JOIN documents d ON d.id=v.document_id
        JOIN jobs j ON j.version_id=v.id WHERE j.status='ready' LIMIT 1`)
    await writeFile(join(root, reference(row, row.attempt)), 'changed')
    expect(await check('after')).not.toBe(before)
    await rm(join(root, reference(row)))
    await expect(check('after')).rejects.toThrow(/ENOENT/)
  } finally {
    vi.unstubAllEnvs()
    await db.query('DROP SCHEMA ' + schema + ' CASCADE')
    await db.end()
    await rm(root, { recursive: true, force: true })
  }
}, 30000)
