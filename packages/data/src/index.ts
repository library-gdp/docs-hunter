import { reference, readDocument } from "./files.js"
import type { Pool, PoolClient } from 'pg'
import { withAccess, requireScope, type Identity } from './access.js'
import { createProjectInput, DataError, historyInput, parse, schemas, versionInput } from './input.js'
import { columns, documentRow, joins, latest, receipt, type Row, type Version } from './rows.js'
import { submit } from './submit.js'
import { log } from './log.js'

export { provisionProject, type Identity } from './access.js'
export { DataError, schemas } from './input.js'
export type { DocumentRow, Receipt, Version } from './rows.js'

async function checkRun(db: PoolClient, projectId: string, runId?: string) {
  if (!runId) return
  const result = await db.query('SELECT 1 FROM workflow_runs WHERE project_id=$1 AND run_id=$2',
    [projectId, runId])
  if (!result.rowCount) throw new DataError('FORBIDDEN', 403)
}

export class DocumentService {
  private readonly origin: string

  constructor(private readonly pool: Pool, webOrigin: string,
    private readonly maxContentBytes = 1024 * 1024) {
    const url = new URL(webOrigin)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid web origin')
    if (!Number.isSafeInteger(maxContentBytes) || maxContentBytes < 1)
      throw new Error('Invalid content limit')
    this.origin = url.origin
  }

  async upload_document(identity: Identity, input: unknown) {
    return submit(this.pool, this.origin, identity, parse(schemas.upload_document, input), this.maxContentBytes)
  }

  async upload_workflow_document(identity: Identity, input: unknown) {
    return submit(this.pool, this.origin, identity, parse(schemas.upload_workflow_document, input),
      this.maxContentBytes)
  }

  async createProject(identity: Identity, input: unknown) {
    requireScope(identity, 'project:create')
    const { project } = parse(createProjectInput, input)
    // Only a freshly inserted project can grant membership.
    const { rows } = await this.pool.query<{ projectId: string }>(`
      WITH created AS (
        INSERT INTO projects (realm,name) VALUES ($1,$2)
        ON CONFLICT (realm,name) DO NOTHING RETURNING id
      )
      INSERT INTO project_access (project_id,user_id,can_read,can_write)
      SELECT id,$3,true,true FROM created RETURNING project_id "projectId"`,
      [identity.realm, project, identity.userId])
    if (!rows.length) throw new DataError('PROJECT_EXISTS', 409)
    return { projectId: rows[0].projectId, project }
  }

  async projects(identity: Identity) {
    requireScope(identity, 'read')
    const result = await this.pool.query<{ projectId: string, project: string }>(`
      SELECT p.id "projectId", p.name project FROM projects p
      JOIN project_access a ON a.project_id=p.id
      WHERE p.realm=$1 AND a.user_id=$2 AND a.can_read ORDER BY p.name`,
      [identity.realm, identity.userId])
    return result.rows
  }

  async list_workflow_runs(identity: Identity, input: unknown) {
    const args = parse(schemas.list_workflow_runs, input)
    return withAccess(this.pool, identity, 'read', args, async (db, projectId) => {
      const result = await db.query<{ runId: string, taskName: string, lastReceivedAt: string }>(`
        SELECT d.run_id "runId", r.task_name "taskName",
          to_char(max(v.received_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') "lastReceivedAt"
        ${joins} WHERE d.project_id=$1 AND d.kind='workflow'
        GROUP BY d.run_id,r.task_name ORDER BY max(v.received_at) DESC,d.run_id`, [projectId])
      return { runs: result.rows }
    })
  }

  async list_directories(identity: Identity, input: unknown) {
    const args = parse(schemas.list_directories, input)
    const { runId, directoryPath } = args
    return withAccess(this.pool, identity, 'read', args, async (db, projectId) => {
      await checkRun(db, projectId, runId)
      const { rows } = await db.query<{ name: string }>(`
        SELECT v.directory_path[$3+1] name ${joins}
        WHERE d.project_id=$1 AND d.run_id IS NOT DISTINCT FROM $2 AND ${latest}
          AND cardinality(v.directory_path)>$3 AND v.directory_path[1:$3]=$4
        GROUP BY 1 ORDER BY max(v.received_at) DESC,1`,
        [projectId, runId, directoryPath.length, directoryPath])
      const directories = rows.map(row => row.name)
      if (!runId) directories.sort()
      return { directoryPath, ...(runId && { runId }), directories }
    })
  }

  async list_documents(identity: Identity, input: unknown) {
    const args = parse(schemas.list_documents, input)
    const { view, runId, query, directoryPath } = args
    return withAccess(this.pool, identity, 'read', args, async (db, projectId) => {
      await checkRun(db, projectId, runId)
      const { rows } = await db.query<Row>(`
        SELECT ${columns} ${joins}
        WHERE d.project_id=$1 AND ${latest}
          AND ($2='recent' OR d.kind=$2)
          AND ($3::text IS NULL OR d.run_id=$3)
          AND ($4::text[] IS NULL OR v.directory_path=$4)
        ORDER BY v.received_at DESC,v.id`, [projectId, view, runId, directoryPath])
      const needle = query?.trim().toLowerCase()
      const documents = rows.filter(row => !needle || row.title.toLowerCase().includes(needle))
        .map(row => documentRow(this.origin, row))
      return { documents, count: documents.length }
    })
  }

  async get_render_status(identity: Identity, input: unknown) {
    const args = parse(schemas.get_render_status, input)
    const row = await withAccess(this.pool, identity, 'read', args, async (db, projectId) => {
      const result = await db.query<Row & { attempt: number, failure_reason: string | null }>(`
        SELECT ${columns}, j.attempt, j.failure_reason ${joins}
        WHERE d.project_id=$1 AND j.id=$2`, [projectId, args.jobId])
      return result.rows[0]
    })
    // A read can recover a missing terminal log. It is not a new transition.
    const result = receipt(this.origin, row)
    log('document.status', {
      jobId: result.jobId, kind: result.kind, state: result.status, number: row.attempt,
      code: result.errorCode, reason: result.errorCode === 'PROVIDER_UNAVAILABLE' ? row.failure_reason : null,
    })
    return result
  }

  async history(identity: Identity, input: unknown) {
    const args = parse(historyInput, input)
    return withAccess(this.pool, identity, 'read', args, async (db, projectId) => {
      const result = await db.query<Row>(`
        SELECT ${columns} ${joins} WHERE d.project_id=$1 AND d.id=$2 ORDER BY v.seq DESC`,
        [projectId, args.documentId])
      if (!result.rowCount) throw new DataError('FORBIDDEN', 403)
      return result.rows.map(row => ({ ...documentRow(this.origin, row), seq: row.seq }))
    })
  }

  async version(identity: Identity, input: unknown): Promise<Version> {
    const args = parse(versionInput, input)
    return withAccess(this.pool, identity, 'read', args, async (db, projectId) => {
      const result = await db.query<Row & Pick<Version, 'format'> & { attempt: number }>(`
        SELECT ${columns}, v.format, j.attempt
        ${joins} WHERE d.project_id=$1 AND d.id=$2 AND v.id=$3`,
        [projectId, args.documentId, args.versionId])
      const row = result.rows[0]
      return { ...documentRow(this.origin, row), seq: row.seq, content: await readDocument(reference(row)),
        format: row.format, html: row.status === 'ready' ? await readDocument(reference(row, row.attempt)) : null }
    })
  }
}
