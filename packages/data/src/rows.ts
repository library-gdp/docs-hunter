import { DataError } from './input.js'

export interface Receipt {
  projectId: string
  documentId: string
  versionId: string
  jobId: string
  kind: 'source' | 'workflow'
  status: 'queued' | 'rendering' | 'ready' | 'failed'
  directoryPath: string[]
  url: string
  runId?: string
  taskName?: string
  errorCode?: string
}

export interface DocumentRow extends Receipt {
  title: string
  receivedAt: string
  source?: { path: string, revision: string }
}

export interface Version extends DocumentRow {
  seq: number
  content: string
  format: 'markdown' | 'text'
  html: string | null
}

export interface Row {
  project_id: string
  document_id: string
  version_id: string
  job_id: string
  kind: Receipt['kind']
  status: Receipt['status']
  directory_path: string[]
  run_id: string
  task_name: string
  error_code: string
  title: string
  received_at: string
  path: string
  revision: string
  seq: number
}

// Return UTC with microseconds so clients can preserve the database's sort order.
export const columns = `
  d.project_id, d.id document_id, v.id version_id, j.id job_id, d.kind, j.status,
  v.directory_path, d.run_id, r.task_name, j.error_code, v.title, v.seq,
  to_char(v.received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') received_at,
  d.path, v.revision`
export const joins = `
  FROM documents d JOIN versions v ON v.document_id=d.id
  JOIN jobs j ON j.version_id=v.id
  LEFT JOIN workflow_runs r ON r.project_id=d.project_id AND r.run_id=d.run_id`
export const latest = `
  v.seq = (SELECT max(x.seq) FROM versions x WHERE x.document_id=d.id)`

const publicErrors = new Set([
  "RENDER_TIMEOUT", "PROVIDER_UNAVAILABLE", "PROVIDER_REJECTED",
  "INVALID_OUTPUT", "LEASE_EXPIRED", "UNSAFE_HTML",
])

export function receipt(origin: string, row: Row): Receipt {
  if (!row) throw new DataError('FORBIDDEN', 403)
  const { project_id: projectId, document_id: documentId, version_id: versionId } = row
  return {
    projectId, documentId, versionId, jobId: row.job_id,
    kind: row.kind, status: row.status, directoryPath: row.directory_path,
    url: `${origin}/projects/${projectId}/documents/${documentId}/versions/${versionId}`,
    ...(row.kind === 'workflow' && { runId: row.run_id, taskName: row.task_name }),
    ...(row.status === 'failed' && publicErrors.has(row.error_code) && { errorCode: row.error_code }),
  }
}

export function documentRow(origin: string, row: Row): DocumentRow {
  return {
    ...receipt(origin, row),
    title: row.title,
    receivedAt: row.received_at,
    ...(row.kind === 'source' && { source: { path: row.path, revision: row.revision } }),
  }
}
