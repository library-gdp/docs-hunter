import type { Context } from 'hono'
import { setCookie } from 'hono/cookie'

export function cookie(c: Context, name: string, value: string) {
  setCookie(c, name, value, {
    secure: true,
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: !value ? 0 : name === '__Host-flow' || name === '__Host-state' ? 600 : 43200,
  })
}

export const esc = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

export function page(c: Context, title: string, content: string) {
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  )
  return c.html(`<!doctype html><html lang="ko"><meta charset=utf-8>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="icon" href="/icon.svg" type="image/svg+xml" sizes="any">
<title>${title} · docs-hunter</title>
<style>
body{font:16px/1.65 system-ui;color:#292727;margin:auto;padding:10vh 22px;max-width:460px;overflow-wrap:anywhere}
b,a{color:#bd391b}button,input{font:inherit;padding:8px 12px;border:1px solid #ddd;border-radius:8px}
input{display:block;width:100%;box-sizing:border-box;margin:4px 0 16px}
button{background:#d44120;color:white;cursor:pointer;margin:12px 6px 12px 0}
button+button{background:white;color:#333}section{border-top:1px solid #eee;padding:16px 0}
</style><b>docs-hunter</b><h1>${title}</h1>${content}</html>`)
}

export function secureHeaders(c: Context) {
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'same-origin')
  c.header('X-Content-Type-Options', 'nosniff')
}
