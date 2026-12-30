import { log } from './packages/data/src/log.ts'
import { readFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'

const { parse } = createRequire(new URL('./packages/auth/package.json', import.meta.url))('yaml')
const { auth, mcp } = parse(readFileSync(process.env.CONFIG_PATH, 'utf8'))
const host = new URL(auth.web).host
const mcpPaths = new Set(['/mcp', '/.well-known/oauth-protected-resource/mcp'])
const endpoint = { hostname: '127.0.0.1', port: 8870 }

if (process.argv[2] === '--check') {
  for (const path of ['/', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp']) {
    await new Promise((resolve, reject) => {
      request({ ...endpoint, headers: { host }, path }, res => {
        res.resume()
        if (res.statusCode !== 200) reject(new Error(path))
        else resolve()
      }).on('error', reject).end()
    })
  }
} else {
  createServer((req, res) => {
    const path = req.url.split('?')[0]
    if (req.headers.host?.toLowerCase() !== host) {
      res.writeHead(404).end()
      return
    }
    const started = performance.now()
    res.once('close', () => {
      const durationMs = performance.now() - started
      const status = res.headersSent ? res.statusCode : undefined
      if (!res.writableFinished || res.statusCode >= 500) log('gateway.failed', { status, durationMs })
      else if (path === '/mcp') log('gateway.response', { status, durationMs })
    })
    const port = mcpPaths.has(path) ? mcp.port : 3000
    const upstream = request({
      hostname: '127.0.0.1', port, method: req.method, path: req.url, headers: req.headers,
    }, response => {
      res.writeHead(response.statusCode, response.headers)
      response.on('error', () => res.destroy())
      response.pipe(res)
    })
    upstream.on('error', () => {
      if (res.headersSent) res.destroy()
      else res.writeHead(502).end()
    })
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  }).listen(endpoint.port, '0.0.0.0')
}
