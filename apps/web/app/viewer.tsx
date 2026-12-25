'use client'

import { useEffect, useRef, useState } from 'react'
import type { DocumentRow } from '@hunter/data'
import {
  branches,
  branchKey,
  date,
  kinds,
  path,
  statuses,
  visible,
  type View,
  type Workspace,
} from '../lib/explorer'
import { Detail } from './detail'
import { Icon } from './icons'

const headings = { source: '문서 탐색기', recent: '최근 접수순', workflow: '작업 탐색기' }

function login() {
  return '/auth/login?next=' + encodeURIComponent(location.pathname)
}

export default function Viewer() {
  const [data, setData] = useState<Workspace>()
  const [request, setRequest] = useState<{ url: string; project?: boolean }>()
  const [error, setError] = useState(0)
  const [view, setView] = useState<View>('source')
  const [query, setQuery] = useState('')
  const [closed, setClosed] = useState(new Set<string>())
  const [collapsed, collapse] = useState(false)
  const [detail, showDetail] = useState(false)
  const [copied, copy] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const main = useRef<HTMLElement>(null)
  const expiry = useRef<number>(0)

  useEffect(() => {
    const controller = new AbortController()
    let poll: number
    let opened = false
    let pinned = request?.url ?? location.pathname
    function fail(status: number) {
      controller.abort()
      clearTimeout(poll)
      clearTimeout(expiry.current)
      setData(undefined)
      setError(status)
    }
    async function read(action: 'open' | 'poll' | 'check') {
      if (controller.signal.aborted) return
      try {
        const url = action === 'check' ? '/session' : pinned === '/' ? '/projects' : pinned
        const start = performance.now()
        const response = await fetch('/bff' + url, {
          signal: controller.signal,
          cache: 'no-store',
          headers: action === 'open' ? { 'X-Open': '1' } : { 'X-Poll': '1' },
        })
        if (controller.signal.aborted) return
        if (!response.ok) {
          if (!request && action === 'open' && response.status === 401) location.replace(login())
          fail(response.status)
          return
        }
        // Start the local deadline at request time, so network latency cannot extend a session.
        const remaining = Number(response.headers.get('X-Expires-In-Ms')) - (performance.now() - start)
        clearTimeout(expiry.current)
        expiry.current = window.setTimeout(() => fail(401), remaining)
        if (action === 'check') return
        const workspace: Workspace = await response.json()
        if (controller.signal.aborted) return
        const doc = workspace.version
        setData(workspace)
        opened = true
        if (action === 'open') {
          pinned = doc ? path(doc) : '/'
          history.replaceState(null, '', pinned)
          if (!request || request.project) {
            setView(doc?.kind ?? 'source')
            setQuery('')
          }
          showDetail(Boolean(request ? !request.project : doc && url !== '/projects'))
          if (doc)
            setClosed((old) => {
              const next = new Set(old)
              for (let i = 0; i <= doc.directoryPath.length; i++) next.delete(branchKey(doc, i))
              return next
            })
          main.current?.scrollTo(0, 0)
          main.current?.querySelector('article')?.scrollTo(0, 0)
        }
        if (doc?.status === 'queued' || doc?.status === 'rendering') {
          poll = window.setTimeout(() => read('poll'), Number(response.headers.get('X-Poll-Ms')))
        }
      } catch {
        if (!controller.signal.aborted) fail(503)
      }
    }
    const check = () => {
      if (opened && !document.hidden) void read('check')
    }
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pageshow', check)
    void read('open')
    return () => {
      controller.abort()
      clearTimeout(poll)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pageshow', check)
    }
  }, [request])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.key !== '/' || event.target === search.current) return
      event.preventDefault()
      collapse(false)
      showDetail(false)
      requestAnimationFrame(() => search.current?.focus())
    }
    document.addEventListener('keydown', shortcut)
    return () => {
      clearTimeout(expiry.current)
      document.removeEventListener('keydown', shortcut)
    }
  }, [])

  if (error)
    return (
      <main role="alert" className="mx-auto max-w-lg p-10">
        <h1>
          {error === 401
            ? '세션이 만료되었습니다.'
            : error === 403
              ? '접근 권한이 없습니다.'
              : '문서를 불러올 수 없습니다.'}
        </h1>
        {error === 401 ? <a href={login()}>다시 로그인</a> : <a href="/">문서 목록으로 돌아가기</a>}
      </main>
    )
  if (!data) return <p className="m-auto">문서를 불러오는 중입니다.</p>

  const { projects, selected, documents, version: doc } = data
  const rows = visible(documents, view, query)
  const open = (url: string) => setRequest({ url })

  function file(row: DocumentRow) {
    const tooltip = date(row) + ' · ' + statuses[row.status]
    return (
      <button
        key={row.documentId}
        className="file"
        aria-current={doc?.documentId === row.documentId}
        data-tooltip={row.title + '\n' + tooltip}
        aria-label={row.title + ', ' + tooltip}
        onClick={() => open(path(row))}
      >
        <Icon name={row.kind} />
        <b>{row.title}</b>
        <i className={row.status} />
      </button>
    )
  }

  function tree(items: DocumentRow[], depth: number): React.ReactNode {
    const { directories, files } = branches(items, depth)
    return (
      <>
        {directories.map(({ name, rows }) => {
          const key = branchKey(rows[0], depth + 1)
          const run = depth === -1
          return (
            <details
              key={key}
              className={run ? 'run' : undefined}
              open={!!query.trim() || !closed.has(key)}
            >
              <summary
                onClick={(event) => {
                  event.preventDefault()
                  if (query.trim()) return
                  const next = new Set(closed)
                  if (!next.delete(key)) next.add(key)
                  setClosed(next)
                }}
              >
                {run ? (
                  <>
                    <Icon name="workflow" />
                    {rows[0].taskName} <span>#{name}</span>
                  </>
                ) : (
                  <>
                    <Icon name="directory" />
                    {name}
                  </>
                )}
              </summary>
              {tree(rows, depth + 1)}
            </details>
          )
        })}
        {files.map(file)}
      </>
    )
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(location.href)
      copy(true)
      setTimeout(() => copy(false), 1500)
    } catch {
      window.prompt('문서 링크를 복사하세요', location.href)
    }
  }
  const crumb = doc
    ? [
        selected?.project,
        ...(doc.runId ? [doc.taskName + ' #' + doc.runId] : []),
        ...doc.directoryPath,
        doc.title,
      ].join(' / ')
    : selected?.project
  return (
    <div className={'viewer' + (collapsed ? ' collapsed' : '') + (detail ? ' detail' : '')}>
      <aside>
        <div id="explorer">
          <header>
            <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
              <rect width="32" height="32" rx="9" fill="#ec552b" />
              <path
                d="M7 10l9-5 9 5-9 5zM7 16l9 5 9-5M7 22l9 5 9-5"
                fill="none"
                stroke="white"
                strokeWidth="2.3"
                strokeLinejoin="round"
              />
            </svg>
            docs-hunter
          </header>
          <label className="field">
            <Icon name="repo" />
            <select
              id="project"
              aria-label="프로젝트"
              value={selected?.project ?? ''}
              onChange={(event) => {
                const id = projects.find((p) => p.project === event.target.value)?.projectId
                if (id) setRequest({ url: '/projects/' + id, project: true })
              }}
            >
              {projects.map((p) => (
                <option key={p.projectId} value={p.project}>
                  {p.project}
                </option>
              ))}
              {!selected && <option value="">읽을 수 있는 프로젝트가 없습니다.</option>}
            </select>
          </label>
          <label className="field">
            <Icon name="search" />
            <input
              ref={search}
              id="search"
              type="search"
              placeholder="문서 검색"
              aria-label="문서 검색"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                showDetail(false)
              }}
            />
            <kbd>/</kbd>
          </label>
          <nav aria-label="문서 유형">
            {(Object.keys(kinds) as View[]).map((tab) => (
              <button
                key={tab}
                value={tab}
                aria-pressed={view === tab}
                onClick={() => {
                  setView(tab)
                  showDetail(false)
                }}
              >
                {kinds[tab]}
              </button>
            ))}
          </nav>
          <div className="caption">
            <span id="heading">{headings[view]}</span>
            <span id="count">{rows.length}</span>
          </div>
          <div id="list" data-view={view}>
            {!rows.length ? (
              <div className="empty">
                일치하는 문서가 없습니다.
                <button
                  onClick={() => {
                    setQuery('')
                    setView('recent')
                  }}
                >
                  검색 조건 초기화
                </button>
              </div>
            ) : view === 'recent' ? (
              rows.map(file)
            ) : (
              tree(rows, view === 'workflow' ? -1 : 0)
            )}
          </div>
        </div>
        <button
          id="toggle"
          aria-controls="explorer"
          aria-expanded={!collapsed}
          aria-label={collapsed ? '사이드바 펼치기' : '사이드바 접기'}
          onClick={() =>
            matchMedia('(max-width:800px)').matches ? showDetail(!!doc) : collapse(!collapsed)
          }
        >
          <Icon name="panel" />
        </button>
      </aside>
      <main ref={main}>
        <div className="toolbar">
          <button id="back" onClick={() => showDetail(false)}>
            ‹ 목록
          </button>
          <Icon name="repo" />
          <span id="crumb">{crumb}</span>
          <a href="/auth/connections">연결 관리</a>
          {doc && (
            <button id="copy" aria-label="링크 복사" onClick={copyLink}>
              {copied ? (
                '복사 완료'
              ) : (
                <>
                  <Icon name="link" />
                  링크 복사
                </>
              )}
            </button>
          )}
        </div>
        {doc ? (
          <Detail key={doc.versionId} doc={doc} history={data.history} open={open} />
        ) : (
          <article>열람할 문서가 없습니다.</article>
        )}
      </main>
    </div>
  )
}
