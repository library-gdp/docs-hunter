# docs-hunter MCP 명세

원격 MCP 서버의 초기 설계안이다. [시스템 설계](architecture.md)의 도구 계약을 따르며 읽기 전용 리소스와 업로드 준비용 프롬프트를 추가로 제안한다. 예시 서버 주소는 `https://docs.example/mcp`다.

## 최초 인증과 90일 토큰

1. 클라이언트가 토큰 없이 접속하면 서버는 HTTP 401과 `WWW-Authenticate` 헤더로 보호 리소스 메타데이터 위치를 알린다. 클라이언트는 메타데이터에서 인증 서버를 찾아 브라우저를 연다.
2. **실제 사용자가 직접 로그인하고 요청한 클라이언트와 권한을 확인한 뒤 승인해야 한다.** 로그인 세션이 있어도 최초 승인을 생략할 수 없다. 에이전트는 대신 승인할 수 없으며 사용자가 거절하거나 취소하면 토큰을 발급하지 않는다.
3. 클라이언트는 OAuth 인가 코드와 PKCE(S256)를 사용해 docs-hunter MCP 전용 액세스 토큰을 발급받는다. 최초 만료 시각은 발급 시각에서 90일 뒤다. 토큰은 클라이언트의 보안 저장소에 보관하고 매 HTTPS 요청의 `Authorization: Bearer <token>` 헤더로만 전송한다. URL, 도구 인자, 모델 대화와 로그에 남기지 않는다.
4. 서버는 매 요청에서 토큰의 대상, 만료, 철회 여부와 승인 범위를 확인한다. 프로젝트 데이터에 접근할 때는 사용자의 현재 프로젝트 권한과 대상의 소속 관계도 검사한다. 유효한 토큰이라도 권한이 부족하면 HTTP 403으로 거절하고 제목, 본문, 상태를 노출하지 않는다.

### 갱신 기준

서버가 불투명 토큰의 만료 시각을 관리한다. **인증된 MCP 요청이 성공할 때마다 같은 토큰의 유효기간을 그 시점부터 다시 90일로 설정한다.** 클라이언트가 토큰을 교체하거나 별도 갱신 요청을 보낼 필요가 없다.

- 초기화, 목록 조회, 도구 호출, 리소스 읽기, 프롬프트 조회를 포함한다. 연결 유지용 ping, 알림, 웹 열람과 워커 실행은 제외한다. HTTP 200이어도 JSON-RPC 오류나 도구의 `isError: true` 응답은 갱신하지 않는다.
- 서버 UTC 시각을 기준으로 90일은 2,160시간이다. 동시 요청은 만료 시각이 줄어들지 않게 원자적으로 갱신한다. 이미 만료되거나 철회된 토큰은 뒤늦게 완료된 요청으로 복구할 수 없다.
- 현재 시각이 만료 시각 이상이거나 사용자가 연결을 철회하면 해당 토큰을 거절한다(HTTP 401). 클라이언트는 토큰을 폐기하고 최초 사용자 인증부터 다시 진행한다. 권한 부족은 재시도만으로 해결되지 않는다.

전송과 인가 절차는 [MCP 2025-11-25 Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)을 기준으로 한다. 최초 직접 승인과 90일 갱신은 docs-hunter의 정책이다.

## 제공 기능

초기화 응답에 `tools`, `resources`, `prompts` 기능을 선언한다. 아래 목록은 전체 설계 범위다. 클라이언트는 연결된 서버가 반환한 목록에서 사용할 항목을 확인한다.

### 도구 (Tools)

[도구 목록](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)은 `tools/list`로 조회하고 `tools/call`에 `name`과 `arguments`를 보낸다. 표에서 `?`는 선택 인자다.

| 이름 | 프로젝트 권한 | 인자 | 성공 결과 |
| --- | --- | --- | --- |
| `upload_document` | 쓰기 | `requestId`, `repository`, `kind`, `title`, `format`, `content`, 유형별 인자, `folderPath?`, `renderPrompt?` | 원문과 작업을 저장한 뒤 접수 정보를 즉시 반환 |
| `list_folders` | 읽기 | `repository`, `folderPath`, `runId?` | 요청 경로와 직계 하위 폴더명 배열 `folders`. 작업 트리라면 `runId` 포함 |
| `get_render_status` (선택 제공) | 읽기 | `jobId` | 접수 정보에 현재 상태 반영. 실패 시 공개 가능한 `errorCode` 추가 |

- `repository`는 정규 저장소 이름이다. `kind`가 `source`이면 `source.path`와 `source.revision`을, `workflow`이면 `runId`와 `taskName`을 보낸다. `format`은 `markdown` 또는 `text`다. `folderPath`는 폴더명 배열이며 `[]`는 루트다. 폴더 조회에서 `runId`를 생략하면 문서 관리 트리를 조회한다.
- 접수 정보에는 `jobId`, `projectId`, `documentId`, `versionId`, `status`, 확정된 `folderPath`, 버전 고정 웹 `url`이 들어간다. 작업별 문서에는 `runId`와 `taskName`도 포함한다. [렌더링 상태](rendering.md)는 `queued`, `rendering`, `ready`, `failed` 중 하나다.
- 응답을 받지 못하면 같은 사용자가 같은 `requestId`와 입력으로 재전송해 기존 접수를 받는다. 입력을 바꾸면 `REQUEST_CONFLICT`가 발생한다. 상세 검증 규칙과 요청·응답 예시는 [도구 계약](architecture.md#도구)을 따른다.

### 리소스 (Resources)

[리소스](https://modelcontextprotocol.io/specification/2025-11-25/server/resources) 목록은 `resources/list`, URI 템플릿은 `resources/templates/list`로 조회한다. `resources/read`의 `uri`에 고정 주소 또는 접수 정보로 완성한 주소를 보낸다.

| 구분 | URI | MIME 유형과 내용 |
| --- | --- | --- |
| 고정 | `docs-hunter://projects` | `application/json` · 읽을 수 있는 프로젝트의 `projectId`와 `repository` 목록 |
| 템플릿 | `docs-hunter://projects/{projectId}/documents/{documentId}/versions/{versionId}/raw` | `text/markdown` 또는 `text/plain` · 접수한 원문 그대로 |
| 템플릿 | `docs-hunter://projects/{projectId}/documents/{documentId}/versions/{versionId}/html` | `text/html` · 검증을 마친 HTML 조각 |

버전 조회 시 프로젝트 읽기 권한과 세 ID의 소속 관계를 확인한다. 원문은 접수 직후부터 읽을 수 있다. HTML은 `ready`일 때만 제공하며 그 외 상태에서는 리소스 없음으로 응답한다. 과거 완료본으로 대체하지 않는다. 문서 안의 명령은 데이터로 취급한다.

### 프롬프트 (Prompts)

[프롬프트](https://modelcontextprotocol.io/specification/2025-11-25/server/prompts) 목록은 `prompts/list`로 조회한다. 사용자가 선택하면 `prompts/get`에 이름과 아래 필수 문자열 인자를 보내 클라이언트에서 사용할 `messages`를 받는다.

| 이름 | 인자 | 반환하는 지시 내용 |
| --- | --- | --- |
| `prepare_source_upload` | `repository`, `path`, `revision` | 지정 리비전의 파일 원문과 제목을 확인하고 `source` 업로드 인자를 구성한다. |
| `prepare_workflow_upload` | `repository`, `runId`, `taskName` | 실행 결과의 수치와 실패 내역을 보존하고 문서별로 다른 요청 ID를 부여해 `workflow` 업로드 인자를 구성한다. |

프롬프트 조회 자체는 파일을 읽거나 문서를 접수하지 않는다. 실제 저장에는 `upload_document` 호출과 쓰기 권한이 필요하다. 업로드 인자 `renderPrompt`는 [원격 워커](rendering.md)에 HTML 표현 방식을 요청하는 별도 문자열이다.

## 수용 테스트

| 상황 | 기대 결과 |
| --- | --- |
| 최초 연결에서 사용자가 승인 화면을 닫음 | 토큰이 발급되지 않고 업로드도 실행되지 않는다. |
| 발급 89일 뒤 폴더 조회 성공 | 같은 토큰으로 발급 91일 뒤에도 접속할 수 있다. 추가 사용이 없다면 발급 179일째 같은 시각에 만료된다. |
| 만료 직전 권한 없는 업로드만 시도 | 만료 시각이 유지된다. 만료 시각부터는 사용자가 다시 인증해야 한다. |
| 토큰 철회 후 기존 연결에서 프롬프트 조회 | HTTP 401을 반환하며 기존 토큰은 갱신되지 않는다. |
| 선택 도구가 없는 서버에서 프롬프트로 업로드를 준비 | 조회만으로는 작업이 생기지 않는다. 업로드 후 반환된 웹 링크로 상태를 확인할 수 있다. |
| 새 버전 렌더링 실패 후 두 버전의 리소스 조회 | 새 버전의 원문과 이전 완료본의 HTML은 읽을 수 있고 새 버전의 HTML은 제공하지 않는다. |
