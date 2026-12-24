const $ = selector => document.querySelector(selector)
const paths = {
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

const kinds = { all:'전체', workflow:'일회성 검증', source:'원본 관리' }
const statusNames = { ready:'완료', rendering:'렌더링 중', queued:'대기 중', failed:'실패' }
const messages = {
  rendering:'에이전트가 본문을 정리하고 있습니다. 원문을 먼저 읽을 수 있습니다.',
  queued:'접수가 완료되었습니다. 워커가 작업을 시작할 때까지 원문을 확인하세요.',
  failed:'렌더링 제한 시간을 초과했습니다. 새 요청 ID로 다시 제출하세요.'
}
// Static fixtures only. Raw text is never inserted as HTML.
const projects = {
  'library-gdp/docs-hunter': [
    {
      title:'문서 업로드 워크플로 검증', ref:'Run #128', state:'ready', time:'14:32',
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
      title:'MCP 도구 설계 가이드', ref:'docs/mcp.md · a91cdb2', state:'ready', time:'13:15',
      raw:'# MCP 도구 설계 가이드\n- upload_document: 원문 접수 후 jobId와 url 반환\n- get_render_status: jobId로 상태 조회 (선택)',
      html:'<h2>원문 접수</h2><p><code>upload_document</code>는 원문을 저장한 뒤 작업 ID와 문서 링크를 반환합니다.</p><pre>jobId, url</pre><h2>상태 조회</h2><p>필요할 때만 <code>get_render_status</code>에 작업 ID를 전달하세요.</p>'
    },
    { title:'에이전트 세션 종료 테스트', ref:'Run #127', state:'rendering', time:'13:02', raw:'## 세션 종료\n시간 초과 후 남은 세션 0개' },
    { title:'프로젝트 식별 규칙', ref:'docs/project.md · f15a281', state:'ready', time:'11:20',
      raw:'# 프로젝트 식별 규칙\n정식 저장소 이름을 사용한다. worktree 경로는 제외한다.',
      html:'<h2>저장소 기준으로 묶기</h2><p>정식 저장소 이름을 사용합니다. 프로젝트를 식별할 때 worktree 경로는 제외합니다.</p>' },
    { title:'대용량 문서 렌더링 검증', ref:'Run #126', state:'failed', time:'10:45', raw:'# 부하 테스트\n동시 요청 50건, 평균 응답 310ms' },
    { title:'웹 뷰어 접근성 점검', ref:'Run #125', state:'queued', time:'09:10', raw:'# 접근성\n키보드 탐색 확인 완료' }
  ],
  'library-gdp/api-gateway': [
    { title:'요청 추적 가이드', ref:'docs/trace.md · 8d3f010', state:'ready', time:'12:40',
      raw:'# 요청 추적\n응답 헤더 X-Request-ID로 로그 검색',
      html:'<h2>요청별 로그 찾기</h2><ol><li>응답 헤더에서 <code>X-Request-ID</code> 값을 복사합니다.</li><li>해당 값으로 로그를 검색합니다.</li></ol>' }
  ]
}
const project = $('#project')
const search = $('#search')
const list = $('#list')
const names = Object.keys(projects)
names.forEach(name => project.add(new Option(name, name)))
const kind = doc => doc.ref.startsWith('Run') ? 'workflow' : 'source'
let filter = 'all'
let current

function drawList() {
  $('nav').replaceChildren()
  for (const [key,label] of Object.entries(kinds)) {
    const button = document.createElement('button')
    button.textContent = label
    button.setAttribute('aria-pressed', filter === key)
    button.onclick = () => { filter = key; drawList() }
    $('nav').append(button)
  }
  list.replaceChildren()
  projects[project.value].forEach((doc,index) => {
    if (filter !== 'all' && filter !== kind(doc)) return
    if (!doc.title.toLowerCase().includes(search.value.trim().toLowerCase())) return
    const button = document.createElement('button')
    button.setAttribute('aria-current', current === doc)
    button.innerHTML = `<b>${icon(kind(doc))}${doc.title}</b>
      <small><i class="${doc.state}"></i>${statusNames[doc.state]} · ${doc.time}</small>`
    button.onclick = () => openDocument(index)
    list.append(button)
  })
  $('#count').textContent = list.childElementCount
  if (!list.childElementCount) {
    list.innerHTML = '<div class="empty">일치하는 문서가 없습니다.<button>검색 조건 초기화</button></div>'
    list.querySelector('button').onclick = resetFilters
  }
}
function resetFilters() {
  search.value = ''
  filter = 'all'
  drawList()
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
  $('#crumb').textContent = project.value.split('/').pop()
  $('#type').innerHTML = icon(kind(current)) + kinds[kind(current)]
  $('h1').textContent = current.title
  $('#meta').innerHTML = icon('time') + '2026. 12. 24. ' + current.time + '　·　' + current.ref
  showRaw(false)
  drawList()
  $('main').scrollTop = 0
}
project.onchange = () => { resetFilters(); openDocument(0,false) }
search.oninput = drawList
$('#htmlView').onclick = () => showRaw(false)
$('#rawView').onclick = () => showRaw(true)
$('#back').onclick = () => document.body.classList.remove('detail')
document.addEventListener('keydown', event => {
  if (event.key === '/' && event.target !== search) {
    event.preventDefault()
    document.body.classList.remove('detail')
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
  openDocument(Number(match[2]))
} else openDocument(0,false)
