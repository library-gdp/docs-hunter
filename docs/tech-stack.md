# docs-hunter 초기 기술 스택 제안

**Next.js(App Router)와 Tailwind CSS로 웹을 구현하고, GitHub Actions로 검증과 이미지 게시를 수행하며 Jenkins에서 Docker Compose로 배포한다.** 현재 [화면 초안](../prototype/index.html)은 HTML, CSS, JavaScript로 작성돼 있다. 나머지 기술 선택은 초기 제안이며 동작과 API 계약은 [기능정의서](functional-specification.md)와 각 설계 문서를 따른다.

**TypeScript로 웹과 서버를 개발하고, PostgreSQL 한 곳에 문서와 렌더링 작업을 저장한다.** 접수 서버와 워커는 별도 프로세스로 실행한다. 워커가 중단돼도 업로드한 사용자는 접수 ID와 버전 링크를 바로 받고 원문을 열 수 있어야 한다.

## 기술 선택

| 영역 | 제안 | 선택 근거 |
| --- | --- | --- |
| 개발 환경 | Node.js LTS, TypeScript strict, pnpm workspace | 한 저장소에서 웹과 서버가 상태 및 오류 타입을 공유하고 서버 전용 코드는 별도 패키지로 관리한다. |
| 웹 | Next.js App Router, React, Tailwind CSS | 공통 레이아웃에 탐색기를 두고 문서와 버전별 URL을 페이지에 연결한다. 검색, 트리 펼침과 접기 등 상호작용은 클라이언트 컴포넌트가 담당한다. |
| 웹 API와 BFF | [Next.js Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers), Zod | 한 Next.js 앱에서 브라우저 세션 처리와 웹 API를 각각 구현한다. 요청과 YAML 설정은 실행 시점에 검증한다. |
| 원격 MCP | [공식 TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk), Streamable HTTP | [MCP 도구](mcp.md)의 입력을 검증한 뒤 접수·조회 로직을 호출한다. 프로토콜 처리는 SDK에 맡긴다. |
| 저장소와 큐 | PostgreSQL, node-postgres(`pg`), node-pg-migrate | 유일 제약, 행 잠금, 조건부 갱신을 SQL로 명시하고 스키마 변경을 버전별로 관리한다. |
| 인증 | [oidc-provider](https://github.com/panva/node-oidc-provider) 후보, PostgreSQL 저장 어댑터 | Web과 MCP가 하나의 인증 서버를 사용한다. 아래 호환성 검증을 통과한 뒤 채택한다. |
| 렌더링 | Node.js 워커, Codex, [OpenAI Codex SDK](https://developers.openai.com/codex/sdk/) (`@openai/codex-sdk`), parse5 | Codex 어댑터가 SDK로 문서별 HTML을 생성하고 워커가 게시 전에 검증한다. |
| 테스트 | Vitest, Playwright | 실제 PostgreSQL과 모의 공급자로 장애 복구를 재현하고 브라우저에서 화면 흐름을 확인한다. |
| CI/CD | GitHub Actions, Jenkins Pipeline | 운영 호스트에서 매분 두 `latest` 다이제스트를 확인하고 배포한 이미지와 설정을 릴리스별로 보관한다. |
| 배포 | Docker Compose | 앱(8870), 워커, Codex를 실행하고 기존 PostgreSQL에 연결한다. |

## 실행 구조와 데이터 흐름

1. **웹**은 같은 출처의 BFF를 호출한다. 프로젝트·탭·작업 실행별로 트리 펼침 상태를 구분한다. 처리 중인 버전을 열면 상태를 주기적으로 조회하고 완료·실패 또는 화면 이탈 시 중단한다. 최신 버전은 서버가 접수 순번으로 결정한다.
2. **Next.js 서버**는 Node.js에서 화면과 BFF, 웹 API를 함께 제공한다. BFF는 브라우저 세션에 연결된 Web 토큰으로 웹 API를 호출한다. **MCP 서버**는 별도 Node.js 프로세스에서 MCP 토큰을 검증한다. 두 API는 각각 인증을 마친 뒤 공통 서비스에서 프로젝트 접근 권한과 문서·버전의 소속을 확인한다.
3. **OAuth 발급 경로**는 Next.js 서버에서 공통 인증 라이브러리로 처리한다. [공통 인증 설계](authentication.md)에 따라 브라우저에는 세션 쿠키를 전달하고 Web 토큰은 BFF가 보관한다. MCP 연결에는 별도 토큰을 발급한다.
4. **워커**는 [Agent 모듈](agent-api.md)의 `Renderer`를 통해 Codex를 호출한다. 초기 배포에서는 `docs-hunter.yaml`의 `renderer.provider`를 `codex`로 지정한다. SDK가 실행할 서버의 Codex CLI와 ChatGPT로 로그인한 전용 `CODEX_HOME`은 [통합 앱에 마운트](../README.md#운영-compose)한다.

### 접수와 작업 선점

[저장 설계](architecture.md)에 따라 원문 파일을 기록하고 문서별 버전과 작업 등록을 커밋한 뒤 응답한다. 호출자와 `requestId`의 유일 제약이 충돌하면 전체를 롤백하고 기존 입력 지문을 비교한다. 같은 요청은 기존 작업을 반환하고 다른 입력은 거절한다.

워커는 [PostgreSQL의 `FOR UPDATE SKIP LOCKED`](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE)로 같은 프로젝트에서 실행 가능한 작업 최대 10건을 선점한다. 같은 트랜잭션에서 `rendering` 전환, 시도 번호 증가와 임대 설정을 마치고 커밋한 다음 에이전트를 호출한다. 잠긴 행을 건너뛰는 조회는 작업 선점에만 사용한다.

임대는 1시간이다. 세션의 MCP가 상태·시도 번호·임대 유효성을 확인하고 HTML 파일 저장 후 `ready` 전환을 커밋한다. 조건이 맞지 않으면 결과를 버린다. 초기에는 별도 메시지 브로커를 두지 않는다. 큐 조회가 접수 지연에 미치는 영향과 작업 대기 시간을 측정해 분리 여부를 판단한다.

### 생성 HTML 처리

세션의 MCP가 parse5로 HTML 조각을 파싱한 뒤 요소와 속성을 허용 목록과 대조한다. 정책 위반이 하나라도 있으면 게시를 거절하고 원문을 유지한다. 웹은 [렌더링 설계](rendering.md)에 따라 검증된 결과를 스크립트 권한이 없는 [sandbox iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox)에 표시하고 원문은 텍스트로 출력한다.

## 구현 순서와 채택 기준

| 순서 | 검증 방법 | 통과 기준 |
| --- | --- | --- |
| 1. 인증 호환성 | 실제 MCP 클라이언트와 Web BFF로 각각 로그인한다. HTTPS 클라이언트 메타데이터 URL, 최초 승인, PKCE S256, 불투명 토큰 발급·철회를 시험한다. | 사전 등록 없이 MCP 연결이 가능하고 잘못된 콜백과 다른 대상의 토큰은 거절된다. 한 연결을 철회해도 다른 연결은 유지된다. 미지원 항목이 있으면 인증 서버 후보를 재검토한다. |
| 2. 접수와 복구 | 실제 PostgreSQL에서 동일 요청과 서로 다른 요청을 동시에 제출한다. 워커를 중단하고 임대 만료 후 다른 워커가 재시도하도록 한다. | 중복 접수는 한 건만 남고 새 요청은 별도 순번을 받는다. 이전 시도의 늦은 결과가 새 결과를 덮어쓰지 않는다. |
| 3. Codex 연동 | 배포용 통합 이미지에서 실제 OpenAI Codex SDK로 성공, 시간 초과, 강제 종료를 재현한다. | 시도당 최대 한 번의 turn, 도구 제한, 시도 ID 기반 세션 회수를 확인한 뒤 배포한다. |
| 4. 웹 수용 테스트 | Playwright로 [제품 수용 시나리오](requirements.md)를 실행한다. | 작업별 펼침 상태, 원문 대조, 버전 링크 복귀, 권한 없는 조회 차단과 금지 HTML 게시 거절을 확인한다. |

## GitHub Actions CI와 Jenkins의 Docker Compose 배포

첫 구현에서 런타임과 패키지의 호환 버전을 확인해 저장소에 고정한다. 다음은 [Jenkinsfile](https://www.jenkins.io/doc/book/pipeline/jenkinsfile/)과 [운영용 Compose 설정](https://docs.docker.com/compose/how-tos/production/)에 반영할 절차다.

1. **검증** — [수동 GitHub Actions 워크플로](jenkins-pipeline.md)가 Ubuntu 러너에서 잠금 파일로 의존성을 설치하고 타입 검사, 단위 테스트, PostgreSQL 통합 테스트를 실행한다. 실제 공급자 검증은 자격 증명이 있는 별도 환경에서 수행한다.
2. **빌드와 통합 테스트** — OAuth를 제공하는 Next.js, MCP 서버, 워커를 포함한 앱 이미지와 Codex 이미지를 빌드한다. 임시 Compose 환경에서 마이그레이션을 적용하고 모의 공급자로 Playwright 수용 테스트를 실행한다.
3. **이미지 게시** — [GitHub Actions](../deploy/README.md#github-actions-준비)가 `main`에서 테스트를 통과하면 Docker Hub의 `<namespace>/docs-hunter-app`과 `<namespace>/docs-hunter-codex`에 게시하고 각 이미지의 다이제스트를 기록한다.
4. **운영 배포** — Jenkins가 SSH로 연결한 운영 호스트에서 Docker Hub에 `HEAD` 요청을 보낸다. 실행 중인 두 이미지의 다이제스트가 모두 바뀌면 [같은 main 빌드인지 검사](jenkins-pipeline.md#jenkins-cd)하고, 검증한 다이제스트로 DB 마이그레이션을 한 번 실행한 뒤 서비스를 갱신한다. 최초 설치와 문서 볼륨 이관은 수동으로 진행한다. PostgreSQL은 앱 배포와 독립적으로 관리한다.
5. **배포 확인과 복구** — 서비스 상태를 확인하고 일반 배포에서 스모크를 선택하면 테스트 문서의 접수·렌더링·열람까지 확인한다. 실패하면 배포를 실패로 기록하고 DB 스키마와 호환되는 이전 이미지로 복구한다. 호환되지 않는 변경은 배포 전에 별도 데이터 복구 절차를 마련한다.
