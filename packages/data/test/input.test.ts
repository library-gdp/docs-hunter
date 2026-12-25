import { describe, expect, it } from 'vitest'
import { schemas } from '../src/index.js'

const valid = {
  project: 'docs-hunter', requestId: '1', title: 'Title', content: 'body', format: 'text',
}
const source = { path: 'docs/mcp.md', revision: 'a123' }

describe('strict tool inputs', () => {
  it.each(['', ' ', '.', '..', 'a/b', 'a\\b'])('rejects directory segment %j everywhere', name => {
    const directoryPath = [name]
    const arg = { ...valid, directoryPath }
    expect(schemas.upload_document.safeParse({ ...arg, source }).success).toBe(false)
    expect(schemas.upload_workflow_document.safeParse({ ...arg, runId: 'x', taskName: 'x' }).success).toBe(false)
    expect(schemas.list_documents.safeParse({ project: arg.project, view: 'source', directoryPath }).success).toBe(false)
    expect(schemas.list_directories.safeParse({ project: arg.project, directoryPath }).success).toBe(false)
  })

  it.each(['', '/abs', '../x', 'docs/../x', 'D:/abs', 'D:\\abs'])('rejects Git path %j', path => {
    expect(schemas.upload_document.safeParse({ ...valid, source: { ...source, path } }).success).toBe(false)
  })

  it('rejects mixed types, malformed data and wrong list scopes', () => {
    for (const extra of [{ kind: 'source' }, { runId: 'x' }, { format: 'html' }, { content: '' },
      { source: { ...source, revision: '' } }, { renderPrompt: ' ' }, { renderPrompt: '한'.repeat(1366) }])
      expect(schemas.upload_document.safeParse({ ...valid, source, ...extra }).success).toBe(false)
    expect(schemas.upload_document.safeParse({ ...valid, source, renderPrompt: 'x'.repeat(4096) }).success).toBe(true)
    for (const extra of [{}, { taskName: ' ' }, { taskName: 'x', source }])
      expect(schemas.upload_workflow_document.safeParse({ ...valid, runId: 'x', ...extra }).success).toBe(false)
    for (const scope of [{ view: 'source', runId: 'x' }, { view: 'recent', runId: 'x' },
      { view: 'recent', directoryPath: [] }, { view: 'workflow', directoryPath: [] }])
      expect(schemas.list_documents.safeParse({ project: valid.project, ...scope }).success).toBe(false)
  })
})
