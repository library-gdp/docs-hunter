import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const repository = 'library-gdp/docs-hunter'
const { CI_RUN_ID: id, ACTIONS_TOKEN: token } = process.env
if (!/^[1-9]\d*$/.test(id)) throw Error('Expected a numeric CI_RUN_ID')
if (!token) throw Error('Missing ACTIONS_TOKEN')
delete process.env.ACTIONS_TOKEN

async function request(path) {
  const response = await fetch(`https://api.github.com/repos/${repository}/actions/${path}`, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok) throw Error(`GitHub Actions ${path}: HTTP ${response.status}`)
  return response
}

async function metadata(path) {
  const response = await request(path)
  return response.json()
}

const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const run = await metadata('runs/' + id)
if (run.path !== '.github/workflows/ci.yml' || run.event !== 'workflow_dispatch' ||
    run.head_repository?.full_name !== repository || run.head_branch !== 'main' ||
    run.head_sha !== revision || run.status !== 'completed' || run.conclusion !== 'success') {
  throw Error(`Expected a successful main CI run for ${revision}`)
}

const name = 'release-' + run.run_attempt
const { artifacts } = await metadata(`runs/${id}/artifacts?name=${name}`)
const artifact = artifacts.find(item => item.name === name && !item.expired)
if (!artifact) throw Error(`Missing or expired artifact ${name} for CI run ${id}`)
const response = await request(`artifacts/${artifact.id}/zip`)
const zip = Buffer.from(await response.arrayBuffer())
if (artifact.digest !== 'sha256:' + hash('sha256', zip)) throw Error('Artifact digest mismatch')

// Read only the expected files. Keep the Compose definition from the trusted checkout.
const dir = mkdtempSync(join(tmpdir(), 'release-'))
try {
  const file = join(dir, 'release.zip')
  writeFileSync(file, zip)
  const read = entry => execFileSync('unzip', ['-p', file, entry])
  if (!read('compose.yaml').equals(readFileSync('deploy/compose.yaml'))) throw Error('Compose mismatch')
  const images = read('images.env').toString()
  const tag = `${revision}-${id}-${run.run_attempt}`
  if (!images.startsWith(`# ${tag}\n`) ||
      !/^# [^\n]+\nAPP_IMAGE=([a-z0-9.:/_-]+)-app@sha256:[0-9a-f]{64}\nCODEX_IMAGE=\1-codex@sha256:[0-9a-f]{64}\n$/.test(images)) {
    throw Error('Invalid image digests or CI tag')
  }
  writeFileSync('deploy/images.env', images)
  console.log(`Verified ${repository} CI release ${tag}`)
} finally {
  rmSync(dir, { recursive: true })
}
