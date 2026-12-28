// Run on the SSH host. Only the two validated manifest digests go to stdout.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function dockerAuth() {
  const directory = process.env.DOCKER_CONFIG || join(homedir(), '.docker')
  let config
  try {
    config = JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
  const hub = 'https://index.docker.io/v1/'
  const keys = [hub, 'docker.io', 'registry-1.docker.io', 'index.docker.io']
  const server = keys.find(key => config.credHelpers?.[key]) || hub
  const helper = config.credHelpers?.[server] || config.credsStore
  let auth
  if (helper) {
    if (!/^[a-zA-Z0-9_.-]+$/.test(helper)) throw Error()
    const { Username, Secret } = JSON.parse(execFileSync('docker-credential-' + helper, ['get'], {
      input: server, encoding: 'utf8', timeout: 5000, stdio: 'pipe',
    }))
    if (!Username || !Secret || Username === '<token>') throw Error()
    auth = Buffer.from(Username + ':' + Secret).toString('base64')
  } else {
    const entry = keys.map(key => config.auths?.[key]).find(Boolean)
    if (!entry) return {}
    auth = entry.auth
    if (!auth || !/^[^:]+:.+$/.test(Buffer.from(auth, 'base64').toString())) throw Error()
  }
  return { Authorization: 'Basic ' + auth }
}

const accept = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ')

async function request(url, method, headers) {
  const response = await fetch(url, { method, headers, redirect: 'error', signal: AbortSignal.timeout(10000) })
  if (response.status !== 200) {
    console.error(`Docker Hub ${method} returned HTTP ${response.status}`)
    throw Error()
  }
  return response
}

try {
  const repository = process.argv[2]
  if (!/^docker\.io\/[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(repository)) {
    console.error('Polling requires docker.io/<namespace>/<repository>')
    throw Error()
  }
  const names = ['app', 'codex'].map(image => repository.slice('docker.io/'.length) + '-' + image)
  const url = new URL('https://auth.docker.io/token?service=registry.docker.io')
  for (const name of names) url.searchParams.append('scope', `repository:${name}:pull`)
  const tokenResponse = await request(url, 'GET', dockerAuth())
  const body = await tokenResponse.json()
  const token = body.token || body.access_token
  if (typeof token !== 'string' || !token) throw Error()
  const digests = await Promise.all(names.map(async name => {
    const response = await request(`https://registry-1.docker.io/v2/${name}/manifests/latest`, 'HEAD', {
      Authorization: 'Bearer ' + token, Accept: accept,
    })
    const digest = response.headers.get('Docker-Content-Digest')
    if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
      console.error('Missing or invalid Docker-Content-Digest for ' + name)
      throw Error()
    }
    return digest
  }))
  console.log(digests.join(' '))
} catch {
  // Helper output, HTTP errors and malformed responses may contain credentials.
  console.error('Docker Hub lookup failed. Check connectivity and Docker login on the deployment host.')
  process.exitCode = 1
}
