import { reference, writeDocument } from '../src/files.js'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DocumentService, provisionProject, type Receipt } from '../src/index.js'

const actor = { userId: 'alice', realm: 'org', scopes: ['read', 'write'] }
const project = 'docs-hunter'
const source = { path: 'docs/mcp.md', revision: 'abc' }
const common = { project, title: 'MCP 도구 설계 가이드', format: 'markdown', content: '<script>\n실패' }
const workflow = { ...common, title: '접수 응답 확인', runId: '128', taskName: '업로드 검증' }
const ids = ({ projectId, documentId, versionId }: Receipt) => ({ projectId, documentId, versionId })

describe.skipIf(!process.env.TEST_DATABASE_URL)('PostgreSQL document service', () => {
  const schema = 'test_' + randomUUID().replaceAll('-', '')
  const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL, options: '-c search_path=' + schema })
  const origin = 'https://docs.example'
  const service = new DocumentService(db, origin)
  const grant = { ...actor, project, read: true, write: true }
  let projectId: string

  beforeAll(async () => {
    await db.query('CREATE SCHEMA ' + schema)
    await db.query(await readFile(new URL('../migrations/1798156800000_documents.sql', import.meta.url), 'utf8'))
    await db.query("ALTER TABLE versions DROP COLUMN content, DROP COLUMN html")
    await db.query(await readFile(new URL('../migrations/1798714400000_failure_reason.sql', import.meta.url), 'utf8'))
    projectId = await provisionProject(db, grant)
  })
  afterAll(async () => {
    await db.query('DROP SCHEMA ' + schema + ' CASCADE')
    await db.end()
  })

  it('only grants access to the creator of a new project in their realm', async () => {
    const creator = { ...actor, userId: 'creator', scopes: ['read', 'project:create'] }
    const input = { project: ' Example ' }
    await expect(service.createProject(actor, input)).rejects.toMatchObject({ status: 403 })
    await expect(service.createProject(creator, { project: 'org/name' })).rejects.toMatchObject({ status: 400 })
    await expect(service.createProject(creator, { project })).rejects.toMatchObject({ status: 409 })
    expect(await service.projects(creator)).toEqual([])
    const created = await service.createProject(creator, input)
    expect(created.project).toBe('Example')
    expect(await service.projects(creator)).toEqual([created])
    expect((await service.createProject({ ...creator, realm: 'other-creator' }, input)).projectId)
      .not.toBe(created.projectId)
  })

  it('serializes first inserts, rolls back duplicates and preserves fixed links', async () => {
    const input = { ...common, source, requestId: 'a', renderPrompt: '표' }
    const receipts = await Promise.all(['a','b','a','b','a'].map(requestId =>
      service.upload_document(actor, { ...input, requestId })))
    const [a, b] = receipts
    expect(receipts).toEqual([a,b,a,b,a])
    expect(a.documentId).toBe(b.documentId)
    expect(a.versionId).not.toBe(b.versionId)
    expect(a.directoryPath).toEqual(['docs'])
    expect(a.status).toBe('queued')
    expect(a.url).toBe(`${origin}/projects/${projectId}/documents/${a.documentId}/versions/${a.versionId}`)
    const history = () => service.history(actor, { projectId, documentId: a.documentId })
    expect((await history()).map(row => row.seq)).toEqual([2,1])
    expect(await service.version(actor, ids(a))).toMatchObject({ content: input.content, html: null })
    expect((await db.query('SELECT render_prompt FROM versions WHERE id=$1', [a.versionId])).rows[0].render_prompt).toBe('표')
    await writeDocument(reference({ project_id: projectId, kind: a.kind,
      version_id: a.versionId, directory_path: a.directoryPath }, 0), '<p>ok</p>')
    await db.query("UPDATE jobs SET status='ready' WHERE id=$1", [a.jobId])
    const moved = ['개발 가이드','MCP']
    await service.upload_document(actor, { ...input, requestId: 'c', directoryPath: moved })
    const last = await service.upload_document(actor, { ...input, requestId: 'd', source: { ...source, revision: 'xyz' } })
    await db.query("UPDATE jobs SET status='failed',error_code='UNSAFE_HTML' WHERE id=$1", [last.jobId])
    expect(last.directoryPath).toEqual(moved)
    expect(await service.version(actor, ids(a))).toMatchObject({ html: '<p>ok</p>', directoryPath: ['docs'] })
    expect(await service.version(actor, ids(last))).toMatchObject({ html: null, errorCode: 'UNSAFE_HTML' })
    expect(await service.get_render_status(actor, { jobId: last.jobId })).toEqual({
      ...last, status: 'failed', errorCode: 'UNSAFE_HTML',
    })
    expect((await service.list_directories(actor, { project, directoryPath: [] })).directories).toEqual(['개발 가이드'])
    const list = await service.list_documents(actor, { project, view: 'recent', query: '  mcp ' })
    expect(list.count).toBe(1)
    expect(list.documents[0]).toMatchObject({ versionId: last.versionId, status: 'failed', source: { revision: 'xyz' } })
    expect(list.documents[0]).not.toHaveProperty('content')
    expect(await service.list_documents(actor, { project, view: 'source', directoryPath: [] })).toEqual({ documents: [], count: 0 })
    expect(await service.upload_document(actor, { ...input, source: { revision: 'abc', path: source.path } })).toEqual(a)
    for (const change of [{ renderPrompt: 'changed' }, { directoryPath: ['docs'] }, { content: 'x' }])
      await expect(service.upload_document(actor, { ...input, ...change })).rejects.toMatchObject({ code: 'REQUEST_CONFLICT' })
    expect(await history()).toHaveLength(4)
  })

  it('isolates workflow roots, orders by latest descendant and detects request conflicts', async () => {
    const directoryPath = ['검증 결과','MCP']
    const submit = (requestId: string, extra = {}) =>
      service.upload_workflow_document(actor, { ...workflow, directoryPath, requestId, ...extra })
    const [a,b,c] = await Promise.all([submit('w'),submit('w'),submit('w2')])
    expect(a).toEqual(b)
    expect(a.documentId).not.toBe(c.documentId)
    const root = await submit('w3', { runId: '126', directoryPath: undefined })
    expect(root.directoryPath).toEqual([])
    await submit('w4', { directoryPath: ['검증 결과','종합'] })
    const { runs } = await service.list_workflow_runs(actor, { project })
    expect(runs.map(r => r.runId)).toEqual(['128','126'])
    const run = { project, runId: '128' }
    expect((await service.list_directories(actor, { ...run, directoryPath: ['검증 결과'] })).directories)
      .toEqual(['종합','MCP'])
    const scope = { ...run, view: 'workflow' }
    expect((await service.list_documents(actor, { ...scope, directoryPath })).count).toBe(2)
    expect((await service.list_documents(actor, scope)).count).toBe(3)
    await expect(service.list_documents(actor, { ...scope, runId: 'other' })).rejects.toMatchObject({ status: 403 })
    await expect(submit('w5', { taskName: 'different' })).rejects.toMatchObject({ code: 'TASK_NAME_CONFLICT' })
    await expect(submit('w2', { taskName: 'different' })).rejects.toMatchObject({ code: 'REQUEST_CONFLICT' })
    await expect(service.upload_document(actor, { ...common, source, requestId: 'w' })).rejects.toMatchObject({ code: 'REQUEST_CONFLICT' })
  })

  it('rolls back the entire losing request across different upload tools', async () => {
    const isolated = 'race'
    await provisionProject(db, { ...grant, project: isolated })
    const request = { project: isolated, requestId: 'collision' }
    const results = await Promise.allSettled([
      service.upload_document(actor, { ...common, source, ...request }),
      service.upload_workflow_document(actor, { ...workflow, ...request }),
    ])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'REQUEST_CONFLICT' } })
    const { documents } = await service.list_documents(actor, { project: isolated, view: 'recent' })
    expect(documents).toHaveLength(1)
    const count = await db.query('SELECT * FROM workflow_runs WHERE project_id=$1', [documents[0].projectId])
    expect(count.rowCount).toBe(documents[0].kind === 'workflow' ? 1 : 0)
  })

  it('logs authorized snapshots without exposing internal details or counting another failure', async () => {
    const saved = await service.upload_workflow_document(actor, { ...workflow, requestId: 'private-status' })
    const jobId = saved.jobId
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      await expect(service.get_render_status({ ...actor, realm: 'other' }, { jobId })).rejects.toMatchObject({ status: 403 })
      expect(info).not.toHaveBeenCalled()
      for (const state of ['queued', 'rendering', 'ready']) {
        await db.query('UPDATE jobs SET status=$2 WHERE id=$1', [jobId, state])
        await service.get_render_status(actor, { jobId })
        expect(JSON.parse(info.mock.calls.at(-1)![0])).toEqual({
          level: 'info', event: 'document.status', jobId, kind: 'workflow', state,
        })
      }
      await db.query(`UPDATE jobs SET status='failed', attempt=3, error_code='PROVIDER_UNAVAILABLE',
        failure_reason='RATE_LIMIT' WHERE id=$1`, [jobId])
      expect(await service.get_render_status(actor, { jobId })).toEqual({
        ...saved, status: 'failed', errorCode: 'PROVIDER_UNAVAILABLE',
      })
      expect(JSON.parse(info.mock.calls.at(-1)![0])).toEqual({
        level: 'info', event: 'document.status', jobId, kind: 'workflow', state: 'failed',
        number: 3, code: 'PROVIDER_UNAVAILABLE', reason: 'RATE_LIMIT',
      })
    } finally {
      info.mockRestore()
    }
  })

  it('enforces independent token scope, live membership, realm and ID relationships', async () => {
    const input = { ...common, source, requestId: 'tenant' }
    const other = { ...actor, realm: 'other' }
    const otherId = await provisionProject(db, { ...grant, ...other })
    const saved = await service.upload_document(other, input)
    expect(saved.projectId).toBe(otherId)
    expect(await service.projects(other)).toEqual([{ projectId: otherId, project }])
    await expect(service.version(actor, ids(saved))).rejects.toMatchObject({ status: 403 })
    await expect(service.version(actor, { ...ids(saved), projectId })).rejects.toMatchObject({ status: 403 })
    await expect(service.version(other, { ...ids(saved), versionId: randomUUID() })).rejects.toMatchObject({ status: 403 })
    await expect(service.upload_document({ ...other, scopes: ['read'] }, input)).rejects.toMatchObject({ status: 403 })
    await provisionProject(db, { ...grant, ...other, read: false, write: false })
    expect(await service.projects(other)).toEqual([])
    await expect(service.get_render_status(other, { jobId: saved.jobId })).rejects.toMatchObject({ status: 403 })
    await expect(service.version(other, ids(saved))).rejects.toMatchObject({ status: 403 })
    await expect(service.list_directories(other, { project, directoryPath: [] })).rejects.toMatchObject({ status: 403 })
    await expect(service.upload_document(other, input)).rejects.toMatchObject({ status: 403 })
  })

  it('rejects invalid projects, paths and oversized UTF-8 before persistence', async () => {
    const limited = new DocumentService(db, origin, 2)
    const input = { ...common, source, content: '한', requestId: 'invalid' }
    await expect(limited.upload_document(actor, input)).rejects.toMatchObject({ code: 'CONTENT_TOO_LARGE' })
    await expect(service.upload_document(actor, { ...input, project: 'org/docs' })).rejects.toMatchObject({ code: 'INVALID_PROJECT' })
    await expect(service.upload_document(actor, { ...input, directoryPath: ['..'] })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect((await db.query("SELECT id FROM jobs WHERE request_id='invalid'")).rowCount).toBe(0)
  })
})
