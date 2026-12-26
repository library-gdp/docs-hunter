import { describe, expect, it, vi } from 'vitest'
import { DataError, type Version } from '@hunter/data'
import { browserApi, webApi } from '../lib/api'
import { branches, branchKey, visible } from '../lib/explorer'

const id = () => crypto.randomUUID()
const project = { projectId: id(), project: 'project' }
const identity = { tokenId: id(), realm: 'test', userId: id(), scopes: ['read'] }
const row: Version = {
  projectId: project.projectId,
  documentId: id(),
  versionId: id(),
  jobId: id(),
  title: 'API Guide',
  content: '<script>',
  kind: 'source',
  seq: 1,
  format: 'text',
  html: null,
  status: 'queued',
  directoryPath: ['docs'],
  receivedAt: '2026-12-01',
  url: '',
}
const endpoint = ['projects', row.projectId, 'documents', row.documentId, 'versions', row.versionId]
function setup() {
  return {
    auth: {
      verify: vi.fn(async (header: string | null) => (header === 'Bearer valid' ? identity : null)),
      touch: vi.fn(async () => undefined),
      webSession: vi.fn(async () => ({ token: 'valid', csrf: 'hidden', expiresInMs: 300 })),
    },
    data: {
      createProject: vi.fn(async () => project),
      projects: vi.fn(async () => [project]),
      list_documents: vi.fn(async () => ({ documents: [row], count: 1 })),
      history: vi.fn(async () => [row]),
      version: vi.fn(async () => row),
    },
    webOrigin: 'https://docs.example',
    pollMs: 123,
  }
}

describe('web API', () => {
  it('requires the web bearer even when called through the BFF; keeps the bearer private and sends CSRF only in the open response header', async () => {
    const service = setup()
    expect((await webApi(service, null, endpoint, false)).status).toBe(401)
    expect(service.data.projects).not.toHaveBeenCalled()
    const response = await browserApi(
      service,
      new Request('https://docs.example', { headers: { 'X-Open': '1' } }),
      endpoint,
    )
    expect(response.headers.get('X-CSRF-Token')).toBe('hidden')
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    expect(response.headers.get('X-Expires-In-Ms')).toBe('300')
    expect(await response.json()).toEqual({
      projects: [project],
      selected: project,
      documents: [row],
      history: [row],
      version: row,
    })
    expect(service.auth.verify).toHaveBeenCalledWith('Bearer valid', 'web')
    expect(service.auth.touch).toHaveBeenCalledExactlyOnceWith(identity)
  })

  it('requires the configured origin and session CSRF token for project creation', async () => {
    const service = setup()
    const create = (origin: string, csrf: string) => browserApi(service,
      new Request('https://docs.example/bff/projects', {
        method: 'POST', headers: { Origin: origin, 'X-CSRF-Token': csrf },
        body: JSON.stringify({ project: 'example' }),
      }), ['projects'])
    expect((await create('https://other.example', 'hidden')).status).toBe(403)
    expect((await create(service.webOrigin, 'wrong')).status).toBe(403)
    expect(service.data.createProject).not.toHaveBeenCalled()
    expect((await create(service.webOrigin, 'hidden')).status).toBe(201)
    expect(service.auth.verify).toHaveBeenCalledWith('Bearer valid', 'web')
    expect(service.data.createProject).toHaveBeenCalledWith(identity, { project: 'example' })
    service.data.createProject.mockRejectedValue(new DataError('PROJECT_EXISTS', 409))
    expect((await create(service.webOrigin, 'hidden')).status).toBe(409)
  })

  it('never extends sessions on polls or checks', async () => {
    const service = setup()
    const request = new Request('https://docs.example', { headers: { 'X-Poll': '1' } })
    const poll = await browserApi(service, request, endpoint)
    expect(poll.headers.get('X-Poll-Ms')).toBe('123')
    expect(poll.headers.has('X-CSRF-Token')).toBe(false)
    expect((await browserApi(service, request, ['session'])).status).toBe(204)
    expect(service.auth.touch).not.toHaveBeenCalled()
    expect(service.data.version).toHaveBeenCalledExactlyOnceWith(identity, {
      projectId: row.projectId,
      documentId: row.documentId,
      versionId: row.versionId,
    })
  })

  it('discards all data and leaves expiry unchanged on denied access', async () => {
    const service = setup()
    service.data.version.mockRejectedValue(new DataError('FORBIDDEN', 403))
    const response = await webApi(service, 'Bearer valid', endpoint, false)
    expect(response.status).toBe(403)
    expect(await response.text()).toBe('')
    expect(service.auth.touch).not.toHaveBeenCalled()
  })
})

describe('explorer', () => {
  it('groups runs and nested directories in latest receipt order without sharing collapse keys', () => {
    const workflow = { ...row, kind: 'workflow' as const, runId: 'a' }
    const other = { ...workflow, runId: 'b' }
    const rows = [
      workflow,
      other,
      { ...workflow, directoryPath: ['a'] },
      { ...workflow, directoryPath: [] },
    ]
    const { directories } = branches(rows, -1)
    expect(directories.map((d) => d.name)).toEqual(['a', 'b'])
    expect(branches(directories[0].rows, 0).directories.map((d) => d.name)).toEqual(['docs', 'a'])
    expect(branches(directories[0].rows, 0).files).toEqual([rows[3]])
    expect(branchKey(other, 1)).not.toBe(branchKey(workflow, 1))
    expect(branchKey(other, 1)).not.toBe(branchKey({ ...other, projectId: id() }, 1))
  })

  it('sorts source directories by name and searches titles within the active view', () => {
    const rows = [row, { ...row, title: 'Intro', directoryPath: ['a'] }]
    expect(branches(rows, 0).directories.map((d) => d.name)).toEqual(['a', 'docs'])
    expect(visible(rows, 'source', ' api ')).toEqual([row])
    expect(visible(rows, 'workflow', ' api ')).toEqual([])
  })
})
