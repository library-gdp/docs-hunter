import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { request } from 'node:http'

const auth = 'Basic ' + Buffer.from('writer:test-password').toString('base64')
createServer({ cert: readFileSync('/tls/ca.crt'), key: readFileSync('/tls/key') }, (req, res) => {
  if (req.method !== 'POST' || req.url !== '/loki/api/v1/push' ||
      req.headers.authorization !== auth || req.headers['x-scope-orgid']) {
    res.writeHead(403).end()
    return
  }
  const upstream = request('http://loki:3100' + req.url, {
    method: 'POST', headers: { 'content-type': req.headers['content-type'] },
  }, response => {
    res.writeHead(response.statusCode)
    response.pipe(res)
  })
  upstream.on('error', () => res.writeHead(502).end())
  req.pipe(upstream)
}).listen(443)
