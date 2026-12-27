// One-time Jenkins cutover. Only a size or a fingerprint goes to stdout.
import { createHash } from 'node:crypto'
import { access, constants, statfs } from 'node:fs/promises'
import pg from 'pg'
import { documentRoot, readDocument, reference } from './files.ts'

const phase = process.argv[2]
const db = new pg.Client({ connectionString: process.env.DATABASE_URL })
await db.connect()
try {
  if (phase === 'preflight' || phase === 'before') {
    const { rows: [state] } = await db.query(`
      SELECT pg_database_size(current_database()) AS db_bytes,
        EXISTS (SELECT FROM jobs WHERE status IN ('queued', 'rendering')) OR
        EXISTS (SELECT FROM render_attempts WHERE cleanup_at IS NOT NULL) AS busy,
        EXISTS (SELECT FROM data_migrations WHERE name='1798156800000_documents') AND
        EXISTS (SELECT FROM worker_migrations WHERE name='1798156800001_worker') AS initialized,
        EXISTS (SELECT FROM data_migrations WHERE name='1798156800002_volume') AS migrated`)
    if (state.busy) throw Error('Drain queued/rendering jobs and pending cleanup before migration')
    if (!state.initialized) throw Error('Missing document or worker migration history')
    if (state.migrated) throw Error('Document volume migration already applied')
    const { rows: [size] } = await db.query(`
      SELECT count(*) AS versions, count(html) AS rendered,
        coalesce(sum(octet_length(content) + coalesce(octet_length(html), 0)), 0) AS bytes
      FROM versions`)
    const root = documentRoot()
    await access(root, constants.W_OK)
    const disk = await statfs(root, { bigint: true })
    const files = BigInt(size.versions) + BigInt(size.rendered)
    if (disk.bavail * disk.bsize < BigInt(size.bytes) + files * disk.bsize ||
        (disk.files > 0n && disk.ffree < files)) throw Error('Insufficient document volume space')
    console.error(`Volume migration: ${size.versions} versions, ${size.rendered} HTML, ${size.bytes} bytes`)
    if (phase === 'preflight') console.log(state.db_bytes)
  } else if (phase === 'after') {
    const { rows: [state] } = await db.query(`
      SELECT EXISTS (SELECT FROM data_migrations WHERE name='1798156800002_volume')
        AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='versions'::regclass
          AND attname IN ('content', 'html') AND NOT attisdropped) AS complete`)
    if (!state.complete) throw Error('Incomplete volume migration')
  } else throw Error('Invalid volume check phase')

  if (phase !== 'preflight') console.log(await fingerprint(phase === 'before'))
} finally {
  await db.end()
}

async function fingerprint(fromDatabase) {
  const hash = createHash('sha256')
  let cursor = null
  for (;;) {
    const { rows } = await db.query(`
      SELECT d.project_id, d.kind, v.directory_path, v.id version_id, j.attempt, j.status
        ${fromDatabase ? ', v.content, v.html' : ''}
      FROM versions v JOIN documents d ON d.id=v.document_id
      LEFT JOIN jobs j ON j.version_id=v.id
      WHERE ($1::uuid IS NULL OR v.id>$1) ORDER BY v.id LIMIT 16`, [cursor])
    if (!rows.length) return hash.digest('hex')
    for (const row of rows) {
      const ready = row.status === 'ready'
      if (!row.status || (fromDatabase && ready !== (row.html != null))) {
        throw Error(`Inconsistent render status for ${row.version_id}`)
      }
      const raw = reference(row)
      const html = ready ? reference(row, row.attempt) : null
      hash.update(JSON.stringify([raw, fromDatabase ? row.content : await readDocument(raw),
        html, html && (fromDatabase ? row.html : await readDocument(html))]))
      cursor = row.version_id
    }
  }
}
