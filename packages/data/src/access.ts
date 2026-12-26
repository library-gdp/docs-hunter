import type { Pool, PoolClient } from 'pg'
import { DataError, parse, schemas } from './input.js'

export interface Identity {
  userId: string
  realm: string
  scopes: string[]
}

// Administrative provisioning only. Uploads never create projects or grant access.
export async function provisionProject(pool: Pool | PoolClient, grant: {
  realm: string, userId: string, project: string, read: boolean, write: boolean
}): Promise<string> {
  parse(schemas.list_workflow_runs, { project: grant.project })
  const result = await pool.query(`
    WITH project AS (
      INSERT INTO projects (realm,name) VALUES ($1,$2)
      ON CONFLICT (realm,name) DO UPDATE SET name=excluded.name RETURNING id
    )
    INSERT INTO project_access (project_id,user_id,can_read,can_write)
    SELECT id,$3,$4,$5 FROM project
    ON CONFLICT (project_id,user_id) DO UPDATE
    SET can_read=excluded.can_read, can_write=excluded.can_write
    RETURNING project_id`,
    [grant.realm, grant.project, grant.userId, grant.read, grant.write])
  return result.rows[0].project_id
}

export function requireScope(identity: Identity, scope: 'read' | 'write' | 'project:create') {
  if (!identity.scopes.includes(scope)) throw new DataError('FORBIDDEN', 403)
}

type Target = { project: string } | { projectId: string } | { jobId: string }

// Keep current membership locked until the protected operation completes.
export async function withAccess<T>(
  pool: Pool, identity: Identity, scope: 'read' | 'write', target: Target,
  operation: (db: PoolClient, projectId: string) => Promise<T>,
): Promise<T> {
  requireScope(identity, scope)
  const [condition, value] = 'project' in target ? ['p.name=$3', target.project]
    : 'projectId' in target ? ['p.id=$3', target.projectId]
    : [`p.id=(SELECT d.project_id FROM documents d JOIN versions v ON v.document_id=d.id
               JOIN jobs j ON j.version_id=v.id WHERE j.id=$3)`, target.jobId]
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const { rows } = await db.query(`
      SELECT p.id FROM projects p JOIN project_access a ON a.project_id=p.id
      WHERE p.realm=$1 AND a.user_id=$2 AND a.can_${scope} AND ${condition}
      FOR SHARE OF a`, [identity.realm, identity.userId, value])
    if (!rows.length) throw new DataError('FORBIDDEN', 403)
    const result = await operation(db, rows[0].id)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}
