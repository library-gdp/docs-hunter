import type { DocumentRow, Version } from '@hunter/data'

type Project = { projectId: string; project: string }
export interface Workspace {
  projects: Project[]
  selected?: Project
  documents: DocumentRow[]
  version?: Version
  history: (DocumentRow & { seq: number })[]
}

export const kinds = { source: '문서 관리', recent: '최근 문서', workflow: '작업별 문서' }
export type View = keyof typeof kinds
export const statuses = { ready: '완료', rendering: '렌더링 중', queued: '대기 중', failed: '실패' }
export const date = (row: DocumentRow) => row.receivedAt.slice(0, 16).replace('T', ' ') + ' UTC'
export const path = (row: DocumentRow) => new URL(row.url).pathname
export const branchKey = (row: DocumentRow, depth: number) =>
  JSON.stringify([row.projectId, row.runId, ...row.directoryPath.slice(0, depth)])

export function visible(documents: DocumentRow[], view: View, search: string) {
  const query = search.trim().toLowerCase()
  return documents.filter(
    (d) => (view === 'recent' || view === d.kind) && d.title.toLowerCase().includes(query),
  )
}

// Insertion order propagates the newest receipt to every workflow ancestor.
export function branches(rows: DocumentRow[], depth: number) {
  const groups = new Map<string, DocumentRow[]>()
  const files = []
  for (const row of rows) {
    const name = depth < 0 ? row.runId : row.directoryPath[depth]
    if (name === undefined) files.push(row)
    else if (groups.has(name)) groups.get(name)!.push(row)
    else groups.set(name, [row])
  }
  const names = [...groups.keys()]
  if (rows[0]?.kind === 'source') names.sort()
  return { files, directories: names.map((name) => ({ name, rows: groups.get(name)! })) }
}
