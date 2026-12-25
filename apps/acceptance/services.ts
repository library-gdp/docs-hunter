import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { expect, test as base } from '@playwright/test'

export const web = 'https://127.0.0.1:14443'
export const issuer = 'https://localhost:14444'

function certificate() {
  const cwd = mkdtempSync(join(tmpdir(), 'hunter-'))
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-x509',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=DNS:localhost,IP:127.0.0.1',
        '-keyout',
        'key.pem',
        '-out',
        'cert.pem',
      ],
      { cwd, stdio: 'pipe' },
    )
    return { key: readFileSync(join(cwd, 'key.pem')), cert: readFileSync(join(cwd, 'cert.pem')) }
  } finally {
    rmSync(cwd, { recursive: true })
  }
}

function proxy(tls: ReturnType<typeof certificate>, auth: boolean) {
  return createServer(tls, (req, res) => {
    const mcp = req.url === '/mcp' || req.url?.startsWith('/.well-known/')
    const target = request(
      {
        hostname: '127.0.0.1',
        port: process.env.E2E_EXTERNAL === '1' ? 18870 : !auth && mcp ? 14001 : 13000,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, 'x-forwarded-proto': 'https' },
      },
      (upstream) => {
        res.writeHead(upstream.statusCode!, upstream.headers)
        upstream.pipe(res)
      },
    )
    target.on('error', () => res.writeHead(502).end())
    res.on('close', () => target.destroy())
    req.pipe(target)
  })
}

export const test = base.extend<{ startWorker: () => void }>({
  startWorker: async ({}, use) => {
    const database = process.env.TEST_DATABASE_URL
    if (!database) throw new Error('TEST_DATABASE_URL required')
    const tls = certificate()
    const roots = getCACertificates()
    const servers = [proxy(tls, false), proxy(tls, true)]
    let worker: ChildProcess | undefined
    try {
      setDefaultCACertificates([...roots, tls.cert.toString()])
      await Promise.all(servers.map((s, i) => once(s.listen(14443 + i, '127.0.0.1'), 'listening')))
      for (const url of [
        web,
        web + '/.well-known/oauth-protected-resource/mcp',
      ]) {
        await expect.poll(async () => (await fetch(url)).status, { message: url }).toBe(200)
      }
      const discovery = await fetch(issuer + '/.well-known/oauth-authorization-server')
      expect(discovery.status).toBe(200)
      expect(await discovery.json()).toMatchObject({ issuer })
      expect((await fetch(web + '/authorize')).status).toBe(404)
      await use(() => {
        if (process.env.E2E_EXTERNAL === '1') {
          if (!process.env.E2E_WORKER_START) throw new Error('E2E_WORKER_START required')
          execFileSync(process.env.E2E_WORKER_START, { cwd: '../..', stdio: 'inherit' })
        } else {
          worker = spawn(process.execPath, ['--import', 'tsx', 'test/mock.ts'], {
            cwd: '../worker',
            stdio: 'inherit',
            env: { ...process.env, DATABASE_URL: database, CONFIG_PATH: resolve('fixtures.yaml') },
          })
        }
      })
    } finally {
      for (const server of servers) {
        server.close()
        server.closeAllConnections()
      }
      setDefaultCACertificates(roots)
      if (worker?.kill('SIGTERM')) await once(worker, 'close')
    }
  },
})
