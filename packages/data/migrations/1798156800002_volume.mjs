import { reference, writeDocument } from '../src/files.ts'

// Run while writers are stopped. Atomic replacements make a rollback/retry safe.
export async function up(pgm) {
  await pgm.db.query('LOCK TABLE versions, jobs IN ACCESS EXCLUSIVE MODE')
  let cursor = null
  for (;;) {
    const { rows } = await pgm.db.query(`
      SELECT d.project_id,d.kind,v.directory_path,v.id version_id,v.content,v.html,j.attempt
      FROM versions v JOIN documents d ON d.id=v.document_id
      LEFT JOIN jobs j ON j.version_id=v.id
      WHERE ($1::uuid IS NULL OR v.id>$1) ORDER BY v.id LIMIT 16`, [cursor])
    if (!rows.length) break
    for (const row of rows) {
      await writeDocument(reference(row), row.content)
      if (row.html != null) await writeDocument(reference(row, row.attempt ?? 0), row.html)
      cursor = row.version_id
    }
  }
  pgm.sql('ALTER TABLE versions DROP COLUMN content, DROP COLUMN html')
}
export const down = false
