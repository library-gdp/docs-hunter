import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import type { Receipt } from '@hunter/data'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { expect, type Page } from '@playwright/test'
import { account, authorize, connect, project } from './client'
import { test, web } from './services'

const source = {
  requestId: 'B',
  project,
  title: 'MCP 도구 설계 가이드',
  format: 'markdown',
  source: { path: 'docs/api.md', revision: 'a91cdb2' },
  content:
    '검증 실패 3/12\n    npm run verify\n<script>window.executed=true</script>' +
    '\n긴 문서의 본문입니다. 줄바꿈에 따라 높이가 달라집니다.'.repeat(50),
  renderPrompt: '표로 정리해 줘.',
}
const workflow = {
  project,
  format: 'text',
  title: '접수 응답',
  content: '검증 완료',
  runId: '128',
  taskName: '업로드 검증',
  directoryPath: ['검증 결과', 'MCP'],
  requestId: 'w1',
}

async function upload(client: Client, input: Record<string, unknown>): Promise<Receipt> {
  const name = 'runId' in input ? 'upload_workflow_document' : 'upload_document'
  const result = await client.callTool({ name, arguments: input })
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
  return result.structuredContent as unknown as Receipt
}

function resource(receipt: Receipt, kind: 'html' | 'raw') {
  return { uri: 'docs-hunter://' + new URL(receipt.url).pathname.slice(1) + '/' + kind }
}

async function webLogin(page: Page, url: string) {
  await page.goto(url)
  await page.getByRole('button', { name: '로그인', exact: true }).click()
  await expect(page).toHaveURL(url)
}

test('MCP 접수부터 게시, 탐색, 접근 제어와 연결 해제까지', async ({
  page,
  browser,
  startWorker,
}) => {
  const realm = crypto.randomUUID()
  const owner = await account(realm)
  const headers = await authorize(page, owner)
  expect((await fetch(web + '/api/projects', { headers })).status).toBe(401)

  const first = await test.step('워커가 꺼진 동안 접수하고 클라이언트 종료', async () => {
    const sdk = await connect(headers)
    const receipt = await upload(sdk, source)
    expect(receipt).toMatchObject({ status: 'queued', directoryPath: ['docs'] })
    expect(new URL(receipt.url).origin).toBe(web)
    await sdk.close()
    return receipt
  })

  const frame = page.frameLocator('iframe[sandbox="allow-same-origin"]').locator('pre')
  const expectFullHeight = () =>
    expect.poll(() => frame.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0)

  await test.step('원문을 확인한 뒤 워커를 시작하면 열린 화면에 완료본이 표시된다', async () => {
    await webLogin(page, first.url)
    await expect(page.locator('article h2')).toHaveText('대기 중')
    await page.locator('#rawView').click()
    await expect(page.locator('article pre')).toHaveJSProperty('textContent', source.content)
    expect(await page.evaluate(() => 'executed' in window)).toBe(false)
    await page.locator('#htmlView').click()
    startWorker()
    await expect(frame).toHaveJSProperty('textContent', source.content, { timeout: 45_000 })
    await expect(page.frameLocator('iframe').locator('script')).toHaveCount(0)
  })

  await test.step('본문 위에서 스크롤하면 제목도 이동하고 상단 경로는 고정된다', async () => {
    await expectFullHeight()
    await frame.hover({ position: { x: 20, y: 20 } })
    await expect(page.locator('article h1')).toBeInViewport()
    await page.mouse.wheel(0, 400)
    await expect(page.locator('article h1')).not.toBeInViewport()
    await expect(page.locator('#crumb')).toBeInViewport()
  })

  const sdk = await connect(headers)
  await test.step('이동한 새 버전의 금지 HTML을 거절해도 과거 버전과 원문은 유지된다', async () => {
    const second = await upload(sdk, {
      ...source,
      requestId: 'C',
      directoryPath: ['개발 가이드', 'MCP'],
      source: { ...source.source, revision: 'c135d3f' },
      content: 'UNSAFE_HTML',
    })
    expect(second.documentId).toBe(first.documentId)
    expect(second.versionId).not.toBe(first.versionId)
    await page.goto(second.url)
    await expect(page.locator('article section')).toContainText('게시를 차단')
    await expect(page.locator('iframe')).toHaveCount(0)
    await expect(sdk.readResource(resource(second, 'html'))).rejects.toMatchObject({ code: -32002 })
    expect((await sdk.readResource(resource(second, 'raw'))).contents[0]).toMatchObject({
      text: 'UNSAFE_HTML',
    })
    expect((await sdk.readResource(resource(first, 'html'))).contents[0]).toMatchObject({
      text: expect.stringContaining('실패 3/12'),
    })
    await page.locator('#history summary').click()
    await expect(page.locator('#history a')).toHaveCount(2)
    await page.locator('#history a').filter({ hasText: 'a91cdb2' }).click()
    await expect(page).toHaveURL(first.url)
    await expect(frame).toHaveJSProperty('textContent', source.content)
    const latest = await upload(sdk, { ...source, requestId: 'D' })
    expect(latest.directoryPath).toEqual(second.directoryPath)
    const result = await sdk.callTool({
      name: 'list_directories',
      arguments: { project, directoryPath: ['개발 가이드'] },
    })
    expect(result.structuredContent).toMatchObject({ directories: ['MCP'] })
  })

  await test.step('동시 재전송, 요청 충돌 및 같은 이름의 두 실행', async () => {
    const [one, retry] = await Promise.all([upload(sdk, workflow), upload(sdk, workflow)])
    expect(retry.jobId).toBe(one.jobId)
    for (const [change, error] of [
      [{ renderPrompt: '표' }, 'REQUEST_CONFLICT'],
      [{ requestId: 'bad', taskName: '다른 이름' }, 'TASK_NAME_CONFLICT'],
      [{ requestId: 'invalid', directoryPath: ['..'] }, 'INVALID_INPUT'],
    ] as const) {
      const result = await sdk.callTool({
        name: 'upload_workflow_document',
        arguments: { ...workflow, ...change },
      })
      expect(result).toMatchObject({ isError: true, content: [{ text: error }] })
    }
    await upload(sdk, { ...workflow, requestId: 'w2', runId: '129', title: '두 번째 결과' })
    const extra = await upload(sdk, { ...workflow, requestId: 'w3' })
    expect(extra.documentId).not.toBe(one.documentId)
    await page.goto(extra.url)
    const runs = page.locator('details.run')
    await expect(runs).toHaveCount(2)
    await expect(runs.first().locator('.file')).toHaveCount(2)
    await expect(runs.first().locator('summary').first()).toContainText('#128')
    await runs.first().locator('summary').filter({ hasText: '검증 결과' }).click()
    await page.getByRole('button', { name: '최근 문서' }).click()
    await expect(page.locator('#crumb')).toHaveText(
      'docs-hunter / 업로드 검증 #128 / 검증 결과 / MCP / 접수 응답',
    )
    await page.getByRole('button', { name: '작업별 문서' }).click()
    await expect(runs.first().locator('.file').first()).toBeHidden()
    await expect(runs.last().locator('.file')).toBeVisible()
    await page.locator('#search').fill('접수 응답')
    await expect(page.locator('.file:visible')).toHaveCount(2)
    await page.locator('#search').clear()
    await page.getByRole('button', { name: '최근 문서' }).click()
    await expect(page.locator('.file')).toHaveCount(4)
    await page.locator('.file').filter({ hasText: source.title }).click()
    const crumb = 'docs-hunter / 개발 가이드 / MCP / ' + source.title
    await expect(page.locator('#crumb')).toHaveText(crumb)
    await page.locator('#toggle').click()
    await expect(page.locator('#explorer')).toBeHidden()
    await page.locator('#toggle').click()
    await page.getByRole('button', { name: '문서 관리' }).click()
    await expect(page.locator('.file[aria-current=true]')).toContainText(source.title)
    await expect(page.locator('#crumb')).toHaveText(crumb)
  })

  await test.step('버전 링크 복사, 모바일 상세에서 검색 단축키와 초기화', async () => {
    await page.goto(first.url)
    await expect(frame).toHaveJSProperty('textContent', source.content)
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: web })
    await page.locator('#copy').click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(first.url)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator('article')).toBeVisible()
    await expectFullHeight()
    await expect(page.locator('#list')).toBeHidden()
    await page.keyboard.press('/')
    await expect(page.locator('#search')).toBeFocused()
    await expect(page.locator('#list')).toBeVisible()
    await page.locator('#search').fill('없는 제목')
    await page.getByRole('button', { name: '검색 조건 초기화' }).click()
    await expect(page.locator('#search')).toHaveValue('')
    await expect(page.locator('.file:visible')).toHaveCount(4)
    await page.setViewportSize({ width: 1280, height: 720 })
  })

  await test.step('긴 문서의 스크립트 없는 모달과 줄별 해설을 본문 안에서 사용한다', async () => {
    const doc = await upload(sdk, { ...workflow, requestId: 'interactive', content: 'INTERACTIVE_HTML' })
    await page.goto(doc.url)
    const body = page.frameLocator('iframe[sandbox="allow-same-origin"]')
    const open = body.getByRole('button', { name: 'build.sh' })
    const dialog = body.getByRole('dialog', { name: 'build.sh' })
    await open.click()
    await expect(dialog).toBeInViewport()
    await expect(dialog.locator('code')).toHaveJSProperty('textContent', "#!/bin/sh\nset -e\n  echo '<script>'\n")
    await expect(body.locator('script')).toHaveCount(0)
    const line = dialog.locator('[data-note]').nth(1)
    const note = () => line.evaluate(el => getComputedStyle(el, '::after').content)
    await line.hover()
    await expect.poll(note).toContain('오류 발생 시 중단')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(open).toBeFocused()
    await open.click()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await expect(line).toBeFocused()
    await expect.poll(note).toContain('오류 발생 시 중단')
    await dialog.getByText('닫기').click()
    await expect(dialog).toBeHidden()
    await body.getByText('설명', { exact: true }).click()
    await expect(body.getByText('빌드 정보')).toBeInViewport()
    await page.keyboard.press('Escape')
    await expect(body.getByText('빌드 단계')).toBeVisible()
    await body.locator('summary').last().click()
    await expect(body.getByText('검증 단계')).toBeVisible()
    await expect(body.getByText('빌드 단계')).toBeHidden()
  })

  await test.step('웹과 오프라인 HTML에서 다이어그램을 확대하고 이동한다', async () => {
    const doc = await upload(sdk, { ...workflow, requestId: 'diagram', content: 'DIAGRAM_HTML' })
    await page.goto(doc.url)
    const body = page.frameLocator('iframe[sandbox="allow-same-origin"]')
    const diagram = body.locator('.diagram').first()
    const svg = diagram.getByRole('img', { name: '게시 과정' })
    const viewport = svg.locator('.svg-pan-zoom_viewport')
    await expect(svg).toHaveAttribute('tabindex', '0')
    await expect(body.locator('script')).toHaveCount(0)
    const transform = () => viewport.evaluate(el => {
      const matrix = (el as SVGGElement).transform.baseVal.getItem(0).matrix
      return [matrix.a, matrix.e, matrix.f].map(n => Math.round(n * 100))
    })
    const initial = await transform()
    await diagram.getByRole('button', { name: '확대' }).click()
    await expect(diagram.locator('output')).toHaveText('125%')
    await expect.poll(async () => (await transform())[0]).toBeGreaterThan(initial[0])
    const zoomed = await transform()
    // Playwright's mouse.move drag detection needs timers inside the script-free frame.
    await svg.dispatchEvent('mousedown', { clientX: 120, clientY: 100, buttons: 1 })
    await svg.dispatchEvent('mousemove', { clientX: 165, clientY: 120, buttons: 1 })
    await svg.dispatchEvent('mouseup', { clientX: 165, clientY: 120 })
    await expect.poll(async () => (await transform())[1]).toBeGreaterThan(zoomed[1])
    await diagram.getByRole('button', { name: '전체 보기' }).click()
    await expect.poll(transform).toEqual(initial)
    await body.locator('summary').click()
    const second = body.getByRole('img', { name: '오류 처리' })
    await expect(second).toHaveAttribute('tabindex', '0')
    await second.press('-')
    await expect(body.locator('output').last()).toHaveText('80%')
    await expect(diagram.locator('output')).toHaveText('100%')

    const [resourceHtml] = (await sdk.readResource(resource(doc, 'html'))).contents
    if (!('text' in resourceHtml)) throw Error('Expected HTML text')
    const file = test.info().outputPath('document.html')
    await writeFile(file, resourceHtml.text)
    const offline = await browser.newPage({ offline: true })
    const requests: string[] = []
    offline.on('request', request => requests.push(request.url()))
    try {
      const url = pathToFileURL(file).href
      await offline.goto(url)
      await expect(offline.locator('script')).toHaveCount(1)
      const image = offline.getByRole('img', { name: '게시 과정' })
      const height = (await image.boundingBox())!.height
      await offline.setViewportSize({ width: 365, height: 760 })
      await expect.poll(async () => (await image.boundingBox())!.height).toBeGreaterThan(height)
      await offline.getByRole('button', { name: '축소' }).click()
      await expect(offline.locator('output').first()).toHaveText('80%')
      await image.press('0')
      await expect(offline.locator('output').first()).toHaveText('100%')
      await image.dispatchEvent('wheel', { deltaY: -100 })
      await expect(offline.locator('output').first()).toHaveText('100%')
      await image.dispatchEvent('wheel', { deltaY: -100, ctrlKey: true })
      await expect(offline.locator('output').first()).not.toHaveText('100%')
      expect(requests).toEqual([url])
    } finally {
      await offline.close()
    }
  })

  await test.step('권한 없는 계정에 작업, 버전, 디렉토리 또는 원문 정보가 노출되지 않는다', async () => {
    const other = await browser.newPage({ ignoreHTTPSErrors: true })
    const denied = await connect(await authorize(other, await account(realm, false)))
    for (const [name, args] of [
      ['get_render_status', { jobId: first.jobId }],
      ['list_directories', { project, directoryPath: [] }],
      ['upload_document', source],
    ] as const) {
      await expect(denied.callTool({ name, arguments: args })).rejects.toMatchObject({ code: 403 })
    }
    await expect(denied.readResource(resource(first, 'raw'))).rejects.toMatchObject({ code: 403 })
    await webLogin(other, first.url)
    await expect(other.getByText('접근 권한이 없습니다.')).toBeVisible()
    const response = await other.request.get(web + '/bff' + new URL(first.url).pathname)
    expect(response.status()).toBe(403)
    expect(await response.text()).toBe('')
    await denied.close()
    await other.close()
  })

  await test.step('다른 인증 영역의 동명 프로젝트는 분리된다', async () => {
    const isolated = await browser.newPage({ ignoreHTTPSErrors: true })
    const other = await connect(await authorize(isolated, await account(crypto.randomUUID())))
    expect((await upload(other, source)).projectId).not.toBe(first.projectId)
    await expect(other.readResource(resource(first, 'raw'))).rejects.toMatchObject({ code: 403 })
    await other.close()
    await isolated.close()
  })

  await test.step('MCP 연결 해제 후 웹 세션은 유지된다', async () => {
    await page.goto(web + '/auth/connections')
    await page.getByRole('button', { name: '연결 해제', exact: true }).click()
    await expect(page.getByText('연결된 MCP가 없습니다.')).toBeVisible()
    await expect(sdk.listTools()).rejects.toMatchObject({ code: 401 })
    await sdk.close()
    await page.clock.install()
    await page.goto(first.url)
    await expect(frame).toHaveJSProperty('textContent', source.content)
  })
  await test.step('유휴 기한이 지나면 열린 화면에서 본문을 지운다', async () => {
    await page.clock.fastForward('31:00')
    await expect(page.getByText('세션이 만료되었습니다.')).toBeVisible()
    await expect(page.locator('article')).toHaveCount(0)
    await expect(page.getByRole('link', { name: '다시 로그인' })).toBeVisible()
  })
})

test('첫 프로젝트를 생성하고 MCP에서 이름으로 업로드한 뒤 프로젝트를 전환한다', async ({
  page, startWorker,
}) => {
  // The fixture starts the HTTPS proxy. Rendering isn't needed here.
  void startWorker
  const sdk = await connect(await authorize(page, await account(crypto.randomUUID(), false)))
  await webLogin(page, web + '/')
  const picker = page.locator('#project')
  const create = page.getByRole('button', { name: '프로젝트 생성' })
  const name = page.getByLabel('프로젝트 이름')
  const submit = page.getByRole('button', { name: '생성', exact: true })
  await picker.click()
  await create.click()
  await name.fill('org/repo')
  await expect(submit).toBeDisabled()
  await name.fill(project)
  await submit.click()
  await expect(picker).toHaveText(project)
  await upload(sdk, source)
  await sdk.close()
  await picker.click()
  await create.click()
  await name.fill(project)
  await submit.click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('이미 사용 중')
  await name.fill('두 번째')
  await submit.click()
  await expect(picker).toHaveText('두 번째')
  await page.setViewportSize({ width: 375, height: 720 })
  await picker.click()
  await page.locator('#project-menu').getByText(project).click()
  await expect(page.locator('#list')).toContainText(source.title)
  await picker.click()
  await page.keyboard.press('Escape')
  await expect(create).toBeHidden()
})
