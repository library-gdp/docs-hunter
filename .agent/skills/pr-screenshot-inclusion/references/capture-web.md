# 웹 브라우저 캡처

데스크톱 웹과 모바일 웹에 적용한다. 프로젝트의 실행 문서와 UI 테스트에서 검증용 URL, 브라우저 도구, 실행 방법을 확인한다.

1. 새 브라우저 컨텍스트를 열고 시나리오에 필요한 브라우저, 뷰포트, 언어와 화면 배율을 설정한다. 모바일 웹은 프로젝트가 지정한 기기 프로필의 화면 크기와 터치 설정을 적용한다. 사용한 브라우저와 뷰포트를 기록한다. [Playwright 기기 에뮬레이션](https://playwright.dev/docs/emulation)
2. 첫 탐색 전에 콘솔 오류와 처리되지 않은 페이지 오류를 수집한다. Playwright API를 쓰면 `console`, `pageerror`, `requestfailed`, `response` 이벤트를 확인한다. 응답을 받은 HTTP 4xx·5xx는 `response`에서 확인한다. MCP나 다른 도구의 진단 기능을 써도 된다. [Playwright Page API](https://playwright.dev/docs/api/class-page)
3. 브라우저에서 클릭, 입력, 탐색을 수행한다. 기대 상태의 요소나 문구가 표시되는지 확인하고, 같은 페이지에서 그 상태를 캡처한다. 기본은 현재 뷰포트로 하고, 관련 내용이 화면 아래까지 이어지는 경우 전체 페이지를 캡처한다.
4. Playwright MCP를 사용하면 `browser_take_screenshot`에서 PNG와 파일명을 지정한다. 프로젝트가 Playwright API를 사용하면 시나리오를 실행한 `page`와 공통 절차에서 정한 절대 경로 `capturePath`로 다음을 실행한다. [Playwright MCP 스크린샷](https://playwright.dev/mcp/tools/screenshots)

   ```js
   await page.screenshot({ path: capturePath, type: "png" });
   ```

5. MCP가 별도 출력 폴더를 쓰면 반환된 파일을 검증 보관 경로로 옮긴다. 저장된 이미지를 열어 뷰포트와 기대 상태를 확인한다. 검증이 끝나면 이번에 만든 컨텍스트와 새로 띄운 브라우저를 닫는다.
