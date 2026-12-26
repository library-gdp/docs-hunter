import { reference, writeDocument } from "./files.js"
import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { withAccess, type Identity } from './access.js'
import { DataError, type Upload } from './input.js'
import { columns, joins, receipt, type Receipt } from './rows.js'

async function lockDocument(db: PoolClient, projectId: string, input: Upload): Promise<string> {
  if ('source' in input) {
    // The upsert locks even an existing path until version allocation commits.
    const { rows } = await db.query(`
      INSERT INTO documents (project_id,kind,path) VALUES ($1,'source',$2)
      ON CONFLICT (project_id,path) DO UPDATE SET path=excluded.path
      RETURNING id`, [projectId, input.source.path])
    return rows[0].id
  }
  const run = await db.query(`
    INSERT INTO workflow_runs (project_id,run_id,task_name) VALUES ($1,$2,$3)
    ON CONFLICT (project_id,run_id) DO UPDATE SET task_name=excluded.task_name
    WHERE workflow_runs.task_name=excluded.task_name`, [projectId, input.runId, input.taskName])
  if (!run.rowCount) throw new DataError('TASK_NAME_CONFLICT')
  const { rows } = await db.query(`
    INSERT INTO documents (project_id,kind,run_id) VALUES ($1,'workflow',$2)
    RETURNING id`, [projectId, input.runId])
  return rows[0].id
}

export async function submit(pool: Pool, origin: string, identity: Identity, input: Upload,
  maxContentBytes: number): Promise<Receipt> {
  if (Buffer.byteLength(input.content) > maxContentBytes) throw new DataError('CONTENT_TOO_LARGE')
  // Zod strict objects emit keys in schema order, including the nested source.
  const tool = 'source' in input ? 'upload_document' : 'upload_workflow_document'
  const fingerprint = createHash('sha256').update(JSON.stringify([tool, input])).digest('hex')
  const key = [identity.realm, identity.userId, input.requestId]
  async function previous(db: PoolClient, projectId: string) {
    const { rows } = await db.query(`
      SELECT ${columns}, j.fingerprint ${joins}
      WHERE j.realm=$1 AND j.user_id=$2 AND j.request_id=$3`, key)
    if (!rows.length) return
    if (rows[0].fingerprint !== fingerprint || rows[0].project_id !== projectId)
      throw new DataError('REQUEST_CONFLICT')
    // Uploads replay the original acknowledgement. Current state is read-only.
    return receipt(origin, { ...rows[0], status: 'queued' })
  }

  try {
    return await withAccess(pool, identity, 'write', input, async (db, projectId) => {
      const existing = await previous(db, projectId)
      if (existing) return existing

      const id = await lockDocument(db, projectId, input)
      const source = 'source' in input ? input.source : undefined
      const { rows: [last] } = await db.query(`
        SELECT seq,directory_path FROM versions WHERE document_id=$1 ORDER BY seq DESC LIMIT 1`, [id])
      const path = input.directoryPath ?? last?.directory_path ?? source?.path.split('/').slice(0,-1) ?? []
      const { rows: [version] } = await db.query(`
        INSERT INTO versions (document_id,seq,title,format,render_prompt,revision,directory_path)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [id, (last?.seq ?? 0) + 1, input.title, input.format,
          input.renderPrompt, source?.revision, path])
      await db.query(`
        INSERT INTO jobs (realm,user_id,request_id,fingerprint,version_id)
        VALUES ($1,$2,$3,$4,$5)`, [...key, fingerprint, version.id])
      await writeDocument(reference({
        project_id: projectId, kind: source ? 'source' : 'workflow',
        directory_path: path, version_id: version.id,
      }), input.content)
      return (await previous(db, projectId))!
    })
  } catch (error) {
    // A concurrent winner can surface as a task name mismatch before job insertion.
    // Recheck only after rolling back all document, run and version changes.
    const duplicate = (error as { constraint?: string }).constraint === 'one_request'
    if (!duplicate && !(error instanceof DataError && error.code === 'TASK_NAME_CONFLICT')) throw error
    const replay = await withAccess(pool, identity, 'write', input, previous)
    if (!replay) throw error
    return replay
  }
}
