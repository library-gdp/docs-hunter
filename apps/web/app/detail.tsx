import { useState } from 'react'
import type { Version } from '@hunter/data'
import { date, kinds, path, statuses, type Workspace } from '../lib/explorer'
import { Icon } from './icons'

const frame = `<!DOCTYPE html><html lang="ko"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
body {display:flow-root;margin:0;font:16px/1.8 system-ui,sans-serif;color:#414852;overflow-wrap:anywhere;word-break:keep-all}
h1,h2,h3 {color:#20242b;letter-spacing:-.04em;margin:32px 0 10px}
h2 {font-size:22px}
p {margin:8px 0 18px}
body>:first-child {margin-top:0}
table {width:100%;border:1px solid #e3e6eb;border-spacing:0;border-radius:10px;overflow:hidden;font-size:14px}
th,td {padding:11px 16px;text-align:left}
th {background:#f7f8fa;font-size:13px;color:#626975}
td {border-top:1px solid #e7e9ed}
pre {white-space:pre-wrap;padding:20px;font:14px/1.8 monospace;background:#202630;color:#edf3fb;border-radius:10px}
blockquote {border-left:3px solid #ec552b;padding-left:16px;margin-left:0}
</style><body>`

const errors: Record<string, string> = {
  RENDER_TIMEOUT: '렌더링 제한 시간을 초과했습니다.',
  PROVIDER_UNAVAILABLE: '렌더링 서비스를 사용할 수 없습니다.',
  PROVIDER_REJECTED: '렌더링 서비스가 요청을 거절했습니다.',
  INVALID_OUTPUT: '렌더링 결과 형식이 올바르지 않습니다.',
  LEASE_EXPIRED: '워커의 처리 기한이 만료되었습니다.',
  UNSAFE_HTML: '안전하지 않은 HTML이 포함되어 게시를 차단했습니다.',
}

function mountDocument(iframe: HTMLIFrameElement) {
  let current: Document | undefined
  let unmount: (() => void) | undefined
  const observer = new ResizeObserver(([entry]) => {
    iframe.style.height = Math.ceil(entry.contentRect.height) + 'px'
  })
  function observeBody() {
    const doc = iframe.contentDocument
    if (!doc?.body || doc === current) return
    observer.disconnect()
    unmount?.()
    unmount = undefined
    current = doc
    observer.observe(doc.body)
    // Run the app's own viewer in the parent. Stored scripts never run in the frame.
    if (doc.querySelector('.diagram > svg')) {
      Promise.all([import('@hunter/renderer/diagram-viewer'), import('svg-pan-zoom')])
        .then(([{ mountDiagrams }, { default: panZoom }]) => {
          if (current === doc) unmount = mountDiagrams(doc, panZoom)
        })
        .catch(() => { /* The static SVG remains readable if the viewer cannot load. */ })
    }
  }
  iframe.addEventListener('load', observeBody)
  observeBody()
  return () => {
    current = undefined
    unmount?.()
    iframe.removeEventListener('load', observeBody)
    observer.disconnect()
  }
}

function Rendered({ doc }: { doc: Version }) {
  if (doc.status === 'ready')
    return (
      <iframe
        title="문서 본문"
        ref={mountDocument}
        sandbox="allow-same-origin"
        srcDoc={frame + doc.html?.split('<script type="module" data-diagrams>', 1)[0]}
        className="block w-full border-0"
      />
    )
  return (
    <>
      <h2>{statuses[doc.status]}</h2>
      <p>
        {doc.status === 'queued'
          ? '접수가 완료되었습니다. 워커가 작업을 시작할 때까지 원문을 확인하세요.'
          : doc.status === 'rendering'
            ? '에이전트가 본문을 정리하고 있습니다. 원문을 먼저 읽을 수 있습니다.'
            : (errors[doc.errorCode ?? ''] ?? '본문을 생성하지 못했습니다.') +
              ' 원문을 확인하고 새 요청 ID로 다시 제출하세요.'}
      </p>
    </>
  )
}

export function Detail({
  doc,
  history,
  open,
}: {
  doc: Version
  history: Workspace['history']
  open: (url: string) => void
}) {
  const [raw, setRaw] = useState(false)
  return (
    <article>
      <div id="type">
        <Icon name={doc.kind} />
        {kinds[doc.kind]}
      </div>
      <h1>{doc.title}</h1>
      <div id="meta">
        <Icon name="time" />
        {date(doc)}　·　
        {doc.source ? doc.source.path + ' · ' + doc.source.revision : 'Run #' + doc.runId}
      </div>
      {doc.source && (
        <details id="history">
          <summary>버전 이력 · v{doc.seq}</summary>
          {history.map((row) => (
            <a
              key={row.versionId}
              href={path(row)}
              aria-current={doc.versionId === row.versionId}
              className="block py-1 hover:underline aria-current:font-bold"
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                open(path(row))
              }}
            >
              v{row.seq} · {row.source?.revision} · {date(row)} · {statuses[row.status]}
            </a>
          ))}
        </details>
      )}
      <div className="tabs">
        <button id="htmlView" aria-pressed={!raw} onClick={() => setRaw(false)}>
          <Icon name="book" />
          문서
        </button>
        <button id="rawView" aria-pressed={raw} onClick={() => setRaw(true)}>
          <Icon name="code" />
          원문
        </button>
      </div>
      <section aria-live="polite">{raw ? <pre>{doc.content}</pre> : <Rendered doc={doc} />}</section>
    </article>
  )
}
