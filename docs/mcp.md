# docs-hunter MCP 명세

원격 MCP 서버의 초기 설계안이다. 문서 접수와 조회를 위한 도구를 정의하고 읽기 전용 리소스와 업로드 준비용 프롬프트를 추가로 제안한다. 예시 서버 주소는 `https://docs.example/mcp`다.

## 최초 인증과 90일 토큰

배경과 공통 검증 절차는 [Web과 MCP의 공통 인증](authentication.md)을 참고한다.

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

#### 저장소 식별

클라이언트가 대상 저장소의 정식 원격 주소에서 호스트와 네임스페이스 전체, 저장소 이름을 추출해 보낸다. 예를 들어 B의 `git@github.com:org/A.git`과 C의 `https://github.com/org/A.git`은 모두 `github.com/org/A`를 제출한다. 호스트만 소문자로 만들고 끝의 슬래시와 .git 접미사를 제거한다. 경로 대소문자는 보존하고 비표준 포트는 포함한다.

서버는 정규 형식을 재검사한다. 사용자 정보, 쿼리, 로컬 경로, 빈 경로 조각, 상대 경로 조각은 거절한다. 저장소를 특정할 수 없으면 `INVALID_REPOSITORY`를 반환한다.

#### upload_document

MCP 서버는 인증된 호출자의 프로젝트 쓰기 권한, 필수 필드, UTF-8 본문 크기 제한을 검사한다. 잘못된 입력은 작업 생성 전에 거절한다.

```json
{
  "requestId": "run-42-api",
  "repository": "github.com/library-gdp/docs-hunter",
  "kind": "source",
  "title": "문서 업로드 API",
  "format": "markdown",
  "content": "# 문서 업로드 API\n접수 후 작업 ID를 반환한다.",
  "folderPath": ["개발 가이드", "MCP"],
  "renderPrompt": "필수 인자와 선택 인자를 표로 구분해 줘.",
  "source": { "path": "docs/api.md", "revision": "a1b2c3d" }
}
```

- 공통 필드는 `requestId`, `repository`, `kind`, `title`, `format`, `content`다. 형식은 `markdown` 또는 `text`다. 빈 본문과 알 수 없는 종류는 거절한다.
- `source` 유형은 저장소 상대 경로와 원본 리비전이 필요하다. 절대 경로와 상위 경로 이동을 거절한다. 미커밋 결과는 `workflow`로 제출한다.
- 두 유형의 선택 인자 `folderPath`는 해당 루트에서 시작하는 폴더명 배열이다. 빈 배열은 루트다. 각 이름은 공백만인 값, 빈 문자열, 점 하나나 둘, 슬래시와 역슬래시를 허용하지 않는다. 없는 폴더는 접수 시 자동으로 구성한다.
- 문서 관리(`source`)는 프로젝트가 루트다. 최초 생략 시 Git 파일의 상위 경로를 쓰며 이후 생략 시 현재 위치를 유지한다. 새 접수에서 명시적으로 변경하면 같은 문서가 이동하고 버전 링크는 유지된다.
- 작업별 문서(`workflow`)는 각 작업이 루트다. `source` 대신 `"runId": "128", "taskName": "업로드 검증"`처럼 비어 있지 않은 실행 ID와 작업명을 보낸다. `folderPath`를 생략하면 작업 루트에 저장한다. 예를 들어 `["검증 결과", "MCP"]`는 해당 작업 안의 두 단계 하위 경로다. 작업명과 실행 ID는 배열에 넣지 않는다. 한 실행의 문서마다 다른 `requestId`를 쓴다. 같은 프로젝트와 실행 ID에 다른 작업명은 거절한다.
- 두 유형 모두 MCP Client 에이전트가 선택 문자열 `renderPrompt`로 HTML 표현 규칙을 요청할 수 있다. 공백뿐이거나 UTF-8 기준 4 KiB를 넘으면 거절한다. 생략하면 기본 지시문만 사용한다.

원문과 작업을 모두 저장한 뒤에만 성공 응답을 보낸다. 워커 호출, 렌더링, 상태 추적은 업로드 호출 경로에 포함하지 않는다.

```json
{
  "jobId": "j42",
  "projectId": "p1",
  "documentId": "d7",
  "versionId": "v9",
  "status": "queued",
  "folderPath": ["개발 가이드", "MCP"],
  "url": "https://docs.example/projects/p1/documents/d7/versions/v9"
}
```

응답의 `url`은 해당 버전에 고정된 웹 링크다. 두 유형 모두 응답의 `folderPath`는 접수 당시 확정 위치다. 작업별 문서 응답은 추가로 `runId`와 `taskName`을 포함한다.

응답을 받지 못하면 같은 사용자가 같은 `requestId`와 입력으로 재전송해 기존 접수를 받는다. 입력을 바꾸면 `REQUEST_CONFLICT`가 발생한다.

#### list_folders

`list_folders({repository, folderPath, runId?})`는 프로젝트 읽기 권한과 같은 경로 규칙을 확인한다. `runId`가 없으면 문서 관리 트리에서, 있으면 해당 프로젝트의 지정한 작업 트리에서만 조회한다. 소속이 확인되지 않는 실행은 거절한다. 지정한 위치에서 직계 하위 폴더명을 중복 없이 정렬해 반환한다. 문서 관리 루트 조회 예시는 `{"folderPath": [], "folders": ["개발 가이드"]}`다. 작업 128에서 `folderPath: ["검증 결과"]`를 조회하면 예시 응답은 `{"runId":"128","folderPath":["검증 결과"],"folders":["MCP","종합"]}`이다. 클라이언트는 반환된 이름을 경로에 추가해 내려가거나 새 경로를 바로 업로드에 지정한다. 하위 폴더가 없으면 빈 목록을 반환한다.

#### get_render_status

선택 도구 `get_render_status({jobId})`는 읽기 권한을 확인하고 업로드 접수 정보에 현재 상태를 반영한다. 실패 시 공개 가능한 `errorCode`만 추가한다. 업로드 직후 폴링할 필요는 없다.

[렌더링 상태](rendering.md)는 `queued`, `rendering`, `ready`, `failed` 중 하나다.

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
