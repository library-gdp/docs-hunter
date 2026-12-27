import { globSync, readFileSync, writeFileSync } from 'node:fs'

// SemVer without build metadata (+ is not allowed in Docker tags).
const version = process.argv[2] ?? ''
const number = '0|[1-9][0-9]*'
const identifier = `(?:${number}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`
const pattern = new RegExp(`^(?:${number})(?:[.](?:${number})){2}(?:-${identifier}(?:[.]${identifier})*)?$`)
if (version.length > 128 || !pattern.test(version)) {
  console.error('Expected a version like 1.2.3 or 1.2.3-rc.1 (max 128 characters, no v prefix or +metadata)')
  process.exit(1)
}

if (process.argv[3] === '--set') {
  for (const file of ['package.json', ...globSync(['apps/*/package.json', 'packages/*/package.json'])]) {
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    manifest.version = version
    writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')
  }
}
