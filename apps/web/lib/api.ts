import { DataError, type DocumentService } from '@hunter/data'
import type { createAuth } from '@hunter/auth'
import { z } from 'zod'

type Services = {
  auth: Pick<ReturnType<typeof createAuth>, 'verify' | 'touch' | 'webSession'>
  data: Pick<DocumentService, 'projects' | 'createProject' | 'list_documents' | 'version' | 'history'>
  webOrigin: string
  pollMs: number
}

const paths = z.union([
  z.tuple([z.literal('projects')]),
  z.tuple([z.literal('projects'), z.uuid()]),
  z.tuple([
    z.literal('projects'),
    z.uuid(),
    z.literal('documents'),
    z.uuid(),
    z.literal('versions'),
    z.uuid(),
  ]),
])

const headers = { 'Cache-Control': 'private, no-store' }
const reject = (status: number) =>
  new Response(null, {
    status,
    headers: status === 401 ? { ...headers, 'WWW-Authenticate': 'Bearer' } : headers,
  })

// Both entry points go through exactly the same bearer and membership checks.
export async function webApi(
  { auth, data }: Services,
  authorization: string | null,
  path: string[],
  poll: boolean,
) {
  try {
    const identity = await auth.verify(authorization, 'web')
    if (!identity) return reject(401)
    const parsed = paths.safeParse(path)
    if (!parsed.success) return reject(400)
    const [, projectId, , documentId, , versionId] = parsed.data
    const projects = await data.projects(identity)
    const selected = projectId ? projects.find((p) => p.projectId === projectId) : projects[0]
    if (!selected) {
      if (projectId) return reject(403)
      return Response.json({ projects, documents: [], history: [] }, { headers })
    }
    const { documents } = await data.list_documents(identity, {
      project: selected.project,
      view: 'recent',
    })
    const first = documents.find((d) => d.kind === 'source') ?? documents[0]
    const target = documentId ? { projectId, documentId, versionId } : first
    const ids = target && {
      projectId: target.projectId,
      documentId: target.documentId,
      versionId: target.versionId,
    }
    const version = ids && (await data.version(identity, ids))
    const history =
      version?.kind === 'source'
        ? await data.history(identity, { projectId: version.projectId, documentId: version.documentId })
        : []
    if (!poll) await auth.touch(identity)
    return Response.json({ projects, selected, documents, version, history }, { headers })
  } catch (error) {
    return reject(error instanceof DataError ? error.status : 503)
  }
}

export async function browserApi(services: Services, request: Request, path: string[]) {
  try {
    const session = await services.auth.webSession(request)
    if (!session) return reject(401)
    if (request.method === 'POST') {
      if (path.length !== 1 || path[0] !== 'projects') return reject(404)
      if (request.headers.get('Origin') !== services.webOrigin ||
          request.headers.get('X-CSRF-Token') !== session.csrf) return reject(403)
      const identity = await services.auth.verify('Bearer ' + session.token, 'web')
      if (!identity) return reject(401)
      const input = await request.json().catch(() => null)
      const project = await services.data.createProject(identity, input)
      return Response.json(project, { status: 201, headers })
    }
    const check = path.length === 1 && path[0] === 'session'
    const response = check
      ? new Response(null, { status: 204, headers })
      : await webApi(services, 'Bearer ' + session.token, path, !request.headers.has('X-Open'))
    if (!response.ok) return response
    const now = check ? session : await services.auth.webSession(request)
    if (!now) return reject(401)
    if (!check && request.headers.has('X-Open')) response.headers.set('X-CSRF-Token', session.csrf)
    response.headers.set('X-Expires-In-Ms', String(now.expiresInMs))
    response.headers.set('X-Poll-Ms', String(services.pollMs))
    return response
  } catch (error) {
    return reject(error instanceof DataError ? error.status : 503)
  }
}
