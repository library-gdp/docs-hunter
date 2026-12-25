const $ = selector => document.querySelector(selector)
const paths = {
  directory: 'M2 6a2 2 0 012-2h6l2 3h8a2 2 0 012 2v10H2z',
  panel: 'M3 4h18v16H3zM9 4v16M16 9l-3 3 3 3',
  repo: 'M5 18V5a2 2 0 012-2h12v18H7a2 2 0 010-4h12M9 7h6',
  search: 'M17 10a7 7 0 11-14 0 7 7 0 0114 0zm-2 5 6 6',
  link: 'M10 13a5 5 0 007 0l3-3a5 5 0 00-7-7l-2 2M14 11a5 5 0 00-7 0l-3 3a5 5 0 007 7l2-2',
  book: 'M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5q-6-2-10 1v15',
  code: 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  workflow: 'M3 3h7v7H3zM14 14h7v7h-7zM6 10v5q0 3 3 3h5',
  source: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h5',
  check: 'M22 12a10 10 0 11-20 0 10 10 0 0120 0zM7 12l3 3 7-7',
  time: 'M22 12a10 10 0 11-20 0 10 10 0 0120 0zM12 6v6l4 2'
}
function icon(name) {
  return `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`
}
document.querySelectorAll('[data-icon]').forEach(el => el.innerHTML = icon(el.dataset.icon))

const kinds = { source:'문서 관리', recent:'최근 문서', workflow:'작업별 문서' }
const statusNames = { ready:'완료', rendering:'렌더링 중', queued:'대기 중', failed:'실패' }
const messages = {
  rendering:'에이전트가 본문을 정리하고 있습니다. 원문을 먼저 읽을 수 있습니다.',
  queued:'접수가 완료되었습니다. 워커가 작업을 시작할 때까지 원문을 확인하세요.',
  failed:'렌더링 제한 시간을 초과했습니다. 새 요청 ID로 다시 제출하세요.'
}
// Static fixtures only. Raw text is never inserted as HTML.
const projects = {
  'docs-hunter': [
    {
      title:'문서 업로드 워크플로 검증', directoryPath:['검증 결과','종합'], runId:'128', state:'ready', time:'2026-12-24T14:32',
      raw:'# 문서 업로드 워크플로 검증\n\n스테이징에서 Markdown 12건 제출. 전부 성공, 총 8.4초.\n- MCP 접수 12/12 0.3초\n- HTML 렌더링 12/12 7.6초\n- 웹 열람 12/12 0.5초\n\n## 재현 방법\n테스트 저장소에서 아래 명령 실행\n\n    npm run verify:upload -- --count 12',
      html:`<div class="summary"><b>${icon('check')}모든 검증 통과</b>문서 12건이 모두 정상적으로 처리되었습니다. 전체 소요 시간은 8.4초입니다.</div>
        <h2>검증 개요</h2><p>스테이징 환경에서 Markdown 문서 12건을 제출하고, MCP 접수부터 HTML 렌더링과 웹 열람까지 각 단계가 정상적으로 작동하는지 확인했습니다.</p>
        <h2>단계별 결과</h2>
        <table><thead><tr><th>검증 단계</th><th>성공 건수</th><th>소요 시간</th><th>결과</th></tr></thead>
        <tbody>${['MCP 접수','HTML 렌더링','웹 열람'].map((step,i) =>
          `<tr><td>${step}</td><td>12 / 12</td><td>${[0.3,7.6,0.5][i]}초</td><td>✓ 통과</td></tr>`).join('')}</tbody></table>
        <h2>재현 방법</h2><p>테스트 저장소에서 다음 명령을 실행합니다.</p><pre>npm run verify:upload -- --count 12</pre>`
    },
    {
      title:'MCP 도구 설계 가이드', directoryPath:['개발 가이드','MCP'], ref:'docs/mcp.md · a91cdb2', state:'ready', time:'2026-12-24T13:15',
      raw:'# MCP 도구 설계 가이드\n- list_workflow_runs: 실행 목록 조회\n- list_directories: 하위 디렉토리 조회\n- list_documents: 문서 목록과 제목 검색\n- upload_document: Git 경로별 일반 문서 upsert\n- upload_workflow_document: 실행별 산출물 추가\n- 두 도구 모두 directoryPath와 renderPrompt 지정 가능. 원문 접수 후 jobId와 url 반환\n- get_render_status: jobId로 상태 조회 (선택)',
      html:'<h2>저장 위치와 렌더링</h2><p><code>list_documents</code>로 문서 목록을 조회하거나 제목을 검색합니다. <code>list_workflow_runs</code>로 실행을 찾고 <code>list_directories</code>로 하위 디렉토리를 확인하세요. 업로드할 때 <code>directoryPath</code>로 저장 위치를, <code>renderPrompt</code>로 HTML 표현 규칙을 지정할 수 있습니다.</p><h2>원문 접수</h2><p><code>upload_document</code>는 Git 경로에 일반 문서를 처음 등록하거나 새 버전을 추가합니다. <code>upload_workflow_document</code>는 실행에 별도 문서를 추가합니다. 두 도구 모두 원문을 저장한 뒤 작업 ID와 문서 링크를 반환합니다.</p><pre>jobId, url</pre><h2>상태 조회</h2><p>필요할 때만 <code>get_render_status</code>에 작업 ID를 전달하세요.</p>'
    },
    { title:'에이전트 세션 종료 테스트', directoryPath:['검증 결과'], runId:'127', state:'rendering', time:'2026-12-24T13:02', raw:'## 세션 종료\n시간 초과 후 남은 세션 0개' },
    { title:'프로젝트 식별 규칙', directoryPath:['개발 가이드'], ref:'docs/project.md · f15a281', state:'ready', time:'2026-12-24T11:20',
      raw:'# 프로젝트 식별 규칙\nproject에 프로젝트 이름 docs-hunter를 보낸다. worktree 경로는 제외한다.',
      html:'<h2>프로젝트 이름으로 묶기</h2><p><code>project</code>에 <code>docs-hunter</code>를 보냅니다. 프로젝트를 식별할 때 worktree 경로는 제외합니다.</p>' },
    { title:'대용량 문서 렌더링 검증', directoryPath:[], runId:'126', state:'failed', time:'2026-12-23T10:45', raw:'# 부하 테스트\n동시 요청 50건, 평균 응답 310ms' },
    { title:'웹 뷰어 접근성 점검', directoryPath:[], runId:'125', state:'queued', time:'2026-12-23T09:10', raw:'# 접근성\n키보드 탐색 확인 완료' },
    { title:'접수 응답 확인', directoryPath:['검증 결과','MCP'], runId:'128', state:'ready', time:'2026-12-24T14:28',
      raw:'12건 모두 jobId 반환', html:'<p>12건 모두 작업 ID를 반환했습니다.</p>' },
    { title:'배포 체크리스트', directoryPath:['운영'], ref:'ops/deploy.md · a91cdb2', state:'ready', time:'2026-12-23T16:10',
      raw:'- 워커 상태 확인', html:'<ul><li>워커 상태 확인</li></ul>' }
  ],
  'api-gateway': [
    { title:'요청 추적 가이드', directoryPath:['운영'], ref:'docs/trace.md · 8d3f010', state:'ready', time:'2026-12-24T12:40',
      raw:'# 요청 추적\n응답 헤더 X-Request-ID로 로그 검색',
      html:'<h2>요청별 로그 찾기</h2><ol><li>응답 헤더에서 <code>X-Request-ID</code> 값을 복사합니다.</li><li>해당 값으로 로그를 검색합니다.</li></ol>' }
  ]
}
const project = $('#project')
const search = $('#search')
const list = $('#list')
const names = Object.keys(projects)
names.forEach(name => project.add(new Option(name, name)))
const tasks = {128:'업로드 검증', 127:'세션 회수', 126:'렌더링 부하 테스트', 125:'웹 뷰어 접근성 점검'}
const kind = doc => doc.runId == null ? 'source' : 'workflow'
const headings = {source:'문서 탐색기', recent:'최근 접수순', workflow:'작업 탐색기'}
const collapsed = new Set()
let filter = 'source'
let current

function documentButton(doc) {
  const button = document.createElement('button')
  button.setAttribute('aria-current', current === doc)
  const date = doc.time.replace('T',' ')
  button.className = 'file'
  button.innerHTML = `${icon(kind(doc))}<b></b><i class="${doc.state}"></i>`
  button.querySelector('b').textContent = doc.title
  button.dataset.tooltip = `${doc.title}\n${date} · ${statusNames[doc.state]}`
  button.setAttribute('aria-label', `${doc.title}, ${date}, ${statusNames[doc.state]}`)
  button.onclick = () => openDocument(projects[project.value].indexOf(doc))
  return button
}

function treeKey(doc, depth) {
  return JSON.stringify([project.value, doc.runId, ...doc.directoryPath.slice(0, depth)])
}

function drawTree(parent, docs, depth = 0) {
  const taskRoot = depth === -1
  const groups = Map.groupBy(docs, doc => taskRoot ? doc.runId : doc.directoryPath[depth])
  const names = [...groups.keys()]
  // Workflow branches inherit the latest upload order of their documents.
  if (kind(docs[0]) === 'source') names.sort()
  for (const name of names) {
    if (name === undefined) continue
    const children = groups.get(name)
    const nextDepth = depth + 1
    const key = treeKey(children[0], nextDepth)
    const directory = document.createElement('details')
    const label = document.createElement('summary')
    if (taskRoot) {
      directory.className = 'run'
      label.innerHTML = `${icon('workflow')}${tasks[name]} <span>#${name}</span>`
    } else {
      label.innerHTML = icon('directory')
      label.append(name)
    }
    directory.open = !!search.value.trim() || !collapsed.has(key)
    label.onclick = () => {
      if (!search.value.trim()) {
        if (directory.open) collapsed.add(key)
        else collapsed.delete(key)
      }
    }
    directory.append(label)
    drawTree(directory, children, nextDepth)
    parent.append(directory)
  }
  for (const doc of groups.get(undefined) || []) parent.append(documentButton(doc))
}

function drawList() {
  for (const button of $('nav').children) {
    button.setAttribute('aria-pressed', filter === button.value)
  }
  const query = search.value.trim().toLowerCase()
  const docs = projects[project.value]
    .filter(doc => (filter === 'recent' || filter === kind(doc)) && doc.title.toLowerCase().includes(query))
    .sort((a,b) => b.time.localeCompare(a.time))
  list.replaceChildren()
  list.dataset.view = filter
  $('#heading').textContent = headings[filter]
  $('#count').textContent = docs.length
  if (!docs.length) {
    list.innerHTML = '<div class="empty">일치하는 문서가 없습니다.<button>검색 조건 초기화</button></div>'
    list.querySelector('button').onclick = resetFilters
  } else if (filter === 'recent') {
    list.append(...docs.map(documentButton))
  } else {
    // Task roots sit one level above each task's relative directory path.
    drawTree(list, docs, filter === 'workflow' ? -1 : 0)
  }
}
for (const [key,label] of Object.entries(kinds)) {
  const button = document.createElement('button')
  button.textContent = label
  button.value = key
  button.onclick = () => {
    filter = key
    document.body.classList.remove('detail')
    drawList()
  }
  $('nav').append(button)
}
function resetFilters() {
  search.value = ''
  filter = 'recent'
  drawList()
}
function setCollapsed(value) {
  document.body.classList.toggle('collapsed', value)
  $('#toggle').setAttribute('aria-expanded', !value)
  $('#toggle').setAttribute('aria-label', value ? '사이드바 펼치기' : '사이드바 접기')
}
$('#toggle').onclick = () => {
  if (matchMedia('(max-width:800px)').matches) document.body.classList.add('detail')
  else setCollapsed(!document.body.classList.contains('collapsed'))
}
function showRaw(raw) {
  $('#htmlView').setAttribute('aria-pressed', !raw)
  $('#rawView').setAttribute('aria-pressed', raw)
  const section = $('section')
  if (raw) {
    const pre = document.createElement('pre')
    pre.textContent = current.raw
    section.replaceChildren(pre)
  } else {
    section.innerHTML = current.html || `<h2>${statusNames[current.state]}</h2><p>${messages[current.state]}</p>`
  }
}
function openDocument(index, detail = true) {
  current = projects[project.value][index]
  document.body.classList.toggle('detail',detail)
  history.replaceState(null,'', '#' + project.selectedIndex + '-' + index)
  const locationParts = [...current.directoryPath]
  if (current.runId != null) locationParts.unshift(`${tasks[current.runId]} #${current.runId}`)
  $('#crumb').textContent = [project.value, ...locationParts, current.title].join(' / ')
  $('#type').innerHTML = icon(kind(current)) + kinds[kind(current)]
  $('h1').textContent = current.title
  $('#meta').innerHTML = icon('time') + current.time.replace('T',' ') + '　·　' + (current.ref || 'Run #' + current.runId)
  showRaw(false)
  if (current.runId != null) collapsed.delete(treeKey(current, 0))
  current.directoryPath.forEach((_,i) => collapsed.delete(treeKey(current, i + 1)))
  drawList()
  $('main').scrollTop = 0
  $('article').scrollTop = 0
}
function openProject() {
  search.value = ''
  const docs = projects[project.value]
  const index = docs.findIndex(doc => kind(doc) === 'source')
  filter = index < 0 ? 'workflow' : 'source'
  openDocument(Math.max(0,index), false)
}
project.onchange = openProject
search.oninput = () => {
  document.body.classList.remove('detail')
  drawList()
}
$('#htmlView').onclick = () => showRaw(false)
$('#rawView').onclick = () => showRaw(true)
$('#back').onclick = () => document.body.classList.remove('detail')
document.addEventListener('keydown', event => {
  if (event.key === '/' && event.target !== search) {
    event.preventDefault()
    document.body.classList.remove('detail')
    setCollapsed(false)
    search.focus()
  }
})
$('#copy').onclick = async () => {
  const button = $('#copy')
  try {
    await navigator.clipboard.writeText(location.href)
    button.textContent = '복사 완료'
    setTimeout(() => button.innerHTML = icon('link') + '링크 복사', 1500)
  } catch {
    window.prompt('문서 링크를 복사하세요', location.href)
  }
}
const match = /^#(\d+)-(\d+)$/.exec(location.hash)
if (match && projects[names[match[1]]]?.[match[2]]) {
  project.selectedIndex = Number(match[1])
  filter = kind(projects[project.value][match[2]])
  openDocument(Number(match[2]))
} else openProject()
