import { readFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'

const { parse } = createRequire(new URL('./packages/auth/package.json', import.meta.url))('yaml')
const { auth, mcp } = parse(readFileSync(process.env.CONFIG_PATH, 'utf8'))
const issuer = new URL(auth.issuer).host
const issuerPaths = new Set(['/.well-known/oauth-authorization-server', '/authorize', '/register', '/token'])
const resource = new URL(auth.mcp)
const metadata = '/.well-known/oauth-protected-resource' + resource.pathname
const endpoint = { hostname: '127.0.0.1', port: 8870 }

if (process.argv[2] === '--check') {
  for (const [host, path] of [
    [new URL(auth.web).host, '/'],
    [issuer, '/.well-known/oauth-authorization-server'],
    [resource.host, metadata],
  ]) {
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
    if (req.headers.host?.toLowerCase() === issuer && !issuerPaths.has(path)) {
      res.writeHead(404).end()
      return
    }
    const port = path === resource.pathname || path === metadata ? mcp.port : 3000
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
