import { json } from 'node:stream/consumers'
import { authenticate, provision } from '@hunter/auth'
import { provisionProject } from '@hunter/data'
import { Pool } from 'pg'

const realm = 'team'

async function bootstrap() {
  const { username, password, project } = await json(process.stdin) as Record<string, string>
  const pool = new Pool({ connectionString: process.env.DATABASE_URL })
  try {
    const db = await pool.connect()
    try {
      await db.query('BEGIN')
      await db.query('LOCK TABLE auth_accounts, projects IN SHARE ROW EXCLUSIVE MODE')
      const existing = await db.query('SELECT FROM auth_accounts UNION ALL SELECT FROM projects LIMIT 1')
      if (existing.rowCount) {
        // A previous install may have committed just before the current link update failed.
        const userId = await authenticate(db, username, password)
        const grant = await db.query(`
          SELECT FROM projects p JOIN project_access a ON a.project_id=p.id
          WHERE p.realm=$1 AND p.name=$2 AND a.user_id=$3 AND a.can_read AND a.can_write`,
          [realm, project, userId])
        if (!grant.rowCount) throw Error('Conflicting bootstrap state')
      } else {
        const userId = await provision(db, realm, username, password)
        await provisionProject(db, { realm, userId, project, read: true, write: true })
      }
      await db.query('COMMIT')
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally {
      db.release()
    }
  } finally {
    await pool.end()
  }
}

bootstrap().catch(() => {
  // Parser and database errors may include credentials.
  console.error('Initial account setup failed. Check credentials, project and existing database state.')
  process.exitCode = 1
})
