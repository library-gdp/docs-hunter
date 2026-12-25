import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const { parse, stringify } = createRequire(resolve('packages/auth/package.json'))('yaml')
const { CODEX_HOME, CODEX_UID, CODEX_GID, SMOKE_PROJECT, SMOKE_TOKEN } = process.env

function check(condition, name) {
  if (!condition) throw new Error('Invalid ' + name)
}

function https(name, originOnly = false) {
  const value = process.env[name]
  check(URL.canParse(value), name)
  const url = new URL(value)
  check(url.protocol === 'https:' && !url.username && !url.password &&
    !/[\s?#'\\]/.test(value) && value === (originOnly ? url.origin : url.href), name)
  return value
}

check(/^\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(CODEX_HOME) &&
  !CODEX_HOME.split('/').some(part => part === '.' || part === '..'), 'CODEX_HOME')
for (const [name, value] of Object.entries({ CODEX_UID, CODEX_GID })) {
  check(/^[1-9]\d*$/.test(value) && Number(value) <= 2147483647, name)
}
check(SMOKE_PROJECT?.trim() && !/['\\\x00-\x1f]/.test(SMOKE_PROJECT), 'SMOKE_PROJECT')
check(SMOKE_TOKEN && !/[^\x21-\x7e]/.test(SMOKE_TOKEN), 'SMOKE_TOKEN')

const config = parse(readFileSync('docs-hunter.yaml', 'utf8'))
config.auth.issuer = https('AUTH_ISSUER', true)
config.auth.web = https('WEB_URL', true)
config.auth.mcp = https('MCP_URL')
const smokeUrl = process.env.SMOKE_MCP_URL ? https('SMOKE_MCP_URL') : config.auth.mcp

const dir = process.argv[2]
writeFileSync(dir + '/docs-hunter.yaml', stringify(config))
writeFileSync(dir + '/production.env', `CODEX_HOME=${CODEX_HOME}
CODEX_UID=${CODEX_UID}
CODEX_GID=${CODEX_GID}
`)
writeFileSync(dir + '/smoke.env', `SMOKE_MCP_URL='${smokeUrl}'
SMOKE_PROJECT='${SMOKE_PROJECT}'
`)
