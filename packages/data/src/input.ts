import { z } from 'zod'

export class DataError extends Error {
  constructor(readonly code: string, readonly status = 400) {
    super(code)
  }
}

const text = z.string().refine(s => s.isWellFormed() && !s.includes('\0'))
const required = text.refine(s => s.trim().length > 0)
const name = required.regex(/^[^/\\]+$/)
const project = name.describe(
  'docs-hunter://projects에서 선택한 project 값(프로젝트 이름)을 대소문자까지 그대로 입력하세요. 예: docs-hunter. projectId나 org/docs-hunter 같은 경로는 사용할 수 없습니다.',
)
export const createProjectInput = z.strictObject({ project: name.trim().min(1).max(128) })
const segment = name.refine(s => s !== '.' && s !== '..')
const directoryPath = z.array(segment)
const source = z.strictObject({
  path: required.refine(path =>
    !/^[a-z]:\//i.test(path) &&
    path.split('/').every(name => segment.safeParse(name).success)),
  revision: required,
})
const runId = required
const common = {
  requestId: required,
  project,
  title: required,
  format: z.enum(['markdown', 'text']),
  content: text.min(1),
  directoryPath: directoryPath.optional(),
  renderPrompt: required.refine(s => Buffer.byteLength(s) <= 4096).optional(),
}

export const schemas = {
  upload_document: z.strictObject({ ...common, source }),
  upload_workflow_document: z.strictObject({ ...common, runId, taskName: required }),
  list_workflow_runs: z.strictObject({ project }),
  list_directories: z.strictObject({ project, directoryPath, runId: runId.optional() }),
  list_documents: z.strictObject({
    project,
    view: z.enum(['source', 'workflow', 'recent']),
    query: text.optional(),
    directoryPath: directoryPath.optional(),
    runId: runId.optional(),
  }).refine(({ view, directoryPath, runId }) => {
    if (view === 'recent') return !runId && !directoryPath
    if (view === 'source') return !runId
    return !directoryPath || !!runId
  }),
  get_render_status: z.strictObject({ jobId: z.uuid() }),
}

export const historyInput = z.strictObject({ projectId: z.uuid(), documentId: z.uuid() })
export const versionInput = historyInput.extend({ versionId: z.uuid() })

export type Upload = z.infer<typeof schemas.upload_document | typeof schemas.upload_workflow_document>

export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input)
  if (!result.success) {
    const invalidProject = result.error.issues.some(issue => issue.path[0] === 'project')
    throw new DataError(invalidProject ? 'INVALID_PROJECT' : 'INVALID_INPUT')
  }
  return result.data
}
