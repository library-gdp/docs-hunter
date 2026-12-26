import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'

export interface Location {
  project_id: string
  kind: 'source' | 'workflow'
  directory_path: string[]
  version_id: string
}

export function documentRoot() {
  if (process.env.DOCUMENT_ROOT) return resolve(process.env.DOCUMENT_ROOT)
  if (process.env.TEST_DATABASE_URL) return join(tmpdir(), 'hunter-test-documents')
  throw Error('DOCUMENT_ROOT required')
}

export function reference(row: Location, attempt?: number) {
  const kind = row.kind === 'source' ? 'normal-document' : 'task-document'
  const parts = row.directory_path
  // Preserve logical paths in metadata even when they exceed filesystem limits.
  const path = parts.some(s => !s || s === '.' || s === '..' || /[/\\\0]/.test(s)
    || Buffer.byteLength(s) > 240) || Buffer.byteLength(parts.join('/')) > 2048
    ? ['_' + createHash('sha256').update(JSON.stringify(parts)).digest('hex')] : parts
  return [row.project_id, kind, attempt == null ? 'raw' : 'rendered', ...path,
    row.version_id + (attempt == null ? '.txt' : '.' + attempt + '.html')].join('/')
}

function absolute(ref: string) {
  const root = documentRoot()
  const file = resolve(root, ref)
  if (!file.startsWith(root + sep)) throw Error('Invalid document reference')
  return file
}

export function readDocument(ref: string) {
  return readFile(absolute(ref), 'utf8')
}

export async function writeDocument(ref: string, text: string) {
  const file = absolute(ref)
  await mkdir(dirname(file), { recursive: true, mode: 0o750 })
  // The app owns directories. A separate Codex UID inherits the app group
  // from the setgid output directory and only needs write access there.
  if (ref.split('/')[2] === 'raw') {
    const output = dirname(absolute(ref.replace('/raw/', '/rendered/')))
    await mkdir(output, { recursive: true, mode: 0o750 })
    await chmod(output, 0o2770)
  }
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, text, { flag: 'wx', mode: 0o640, flush: true })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}
