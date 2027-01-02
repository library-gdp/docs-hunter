# docs-hunter MCP 명세

원격 MCP 서버의 초기 설계안이다. 문서 접수와 조회를 위한 도구를 정의하고 읽기 전용 리소스와 업로드 준비용 프롬프트를 추가로 제안한다. 예시 서버 주소는 `https://docs.example/mcp`다.

## 인증

[Web과 MCP의 공통 인증](authentication.md)

## 제공 기능

초기화 응답의 `serverInfo.version`은 [프로젝트 버전](jenkins-pipeline.md#prepare와-verify)이다. 초기화 응답에 `tools`, `resources`, `prompts` 기능을 선언한다. 아래 목록은 전체 설계 범위다. 클라이언트는 연결된 서버가 반환한 목록에서 사용할 항목을 확인한다.

### 도구 (Tools)

[도구 목록](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)은 `tools/list`로 조회하고 `tools/call`에 `name`과 `arguments`를 보낸다. 표에서 `?`는 선택 인자다.

| 이름 | 프로젝트 권한 | 인자 | 성공 결과 |
| --- | --- | --- | --- |
| `upload_document` | 쓰기 | 공통 업로드 인자, `source` | 일반 문서 upsert 후 버전 접수 정보 |
| `upload_workflow_document` | 쓰기 | 공통 업로드 인자, `runId`, `taskName` | 실행에 별도 문서를 추가하고 접수 정보 반환 |
| `list_workflow_runs` | 읽기 | `project` | 작업별 문서의 실행 루트 목록 `runs` |
| `list_directories` | 읽기 | `project`, `directoryPath`, `runId?` | 요청 경로와 직계 하위 디렉토리명 배열 `directories`. 작업 트리라면 `runId` 포함 |
| `list_documents` | 읽기 | `project`, `view`, `query?`, `runId?`, `directoryPath?` | 문서별 최신 접수 목록 `documents`와 결과 수 `count` |
| `get_render_status` (선택 제공) | 읽기 | `jobId` | 접수 정보에 현재 상태 반영. 실패 시 공개 가능한 `errorCode` 추가 |

#### 프로젝트 식별

`project`에는 프로젝트 이름만 보낸다. 예를 들어 `docs-hunter://projects`에서 `{"projectId":"p1","project":"docs-hunter"}`를 선택했다면 업로드와 목록 조회에 `"project": "docs-hunter"`를 사용한다. 버전 링크와 리소스 URI에는 계속 `projectId`를 사용한다.

업로드와 목록 조회 도구의 입력 스키마는 `project.description`에서 프로젝트 목록 URI와 이름 입력 예시, 대소문자 구분 규칙을 안내한다.

서버는 검증된 인증 영역 안에서 프로젝트 이름의 대소문자를 구분해 조회하고 권한을 확인한다. 빈 이름, 공백뿐인 값, 경로 구분자(`/`, `\`)가 포함된 값은 `INVALID_PROJECT`로 거절한다.

#### 공통 업로드 인자

일반 문서는 Git 경로를 기준으로 갱신하고 작업별 문서는 실행에 계속 추가한다. 필수 출처와 저장 동작이 달라 두 도구의 `inputSchema`를 분리한다. 각 도구는 공통 인자와 자기 유형의 인자만 허용한다. `kind`는 서버가 도구명으로 결정하는 응답 필드다.

- 필수 문자열은 `requestId`, `project`, `title`, `format`, `content`다. 형식은 `markdown` 또는 `text`이며 빈 본문은 거절한다.
- 선택 인자 `directoryPath`는 루트 기준 디렉토리명 배열이다. 빈 배열은 루트를 지정한다. 조회와 제출 모두 빈 이름, 공백뿐인 이름, `.`, `..`, 슬래시와 역슬래시를 거절한다. 접수 시 없는 디렉토리는 자동으로 구성한다.
- 선택 문자열 `renderPrompt`로 HTML 표현 규칙을 요청할 수 있다. 공백뿐이거나 UTF-8 기준 4 KiB를 넘으면 거절한다. 생략하면 기본 지시문만 사용한다.

MCP 서버는 인증된 호출자의 프로젝트 쓰기 권한, 필수 필드, UTF-8 본문 크기 제한을 검사한다. 잘못된 입력은 작업 생성 전에 거절한다.

#### upload_document — 일반 문서 upsert (`source`)

필수 객체 `source`에는 저장소 상대 경로 `path`와 커밋 리비전 `revision`을 문자열로 지정한다. 빈 값, 절대 경로와 상위 경로 이동을 거절한다.

프로젝트와 `source.path`가 문서 키다. 최초 접수는 문서와 첫 버전을 만든다. 이후 새 `requestId`로 접수하면 제목이나 리비전이 같아도 `documentId`를 유지하고 새 `versionId`, `jobId`, `url`을 발급한다. `directoryPath`를 생략하면 최초에는 Git 파일의 상위 경로를, 이후에는 현재 위치를 사용한다. 경로를 명시해 이동해도 이전 버전과 링크는 유지한다.

```json
{
  "requestId": "run-42-api",
  "project": "docs-hunter",
  "title": "문서 업로드 API",
  "format": "markdown",
  "content": "# 문서 업로드 API\n접수 후 작업 ID를 반환한다.",
  "directoryPath": ["개발 가이드", "MCP"],
  "renderPrompt": "필수 인자와 선택 인자를 표로 구분해 줘.",
  "source": { "path": "docs/api.md", "revision": "a1b2c3d" }
}
```

#### upload_workflow_document — 작업별 문서 추가 (`workflow`)

실행 결과나 미커밋 원문에는 비어 있지 않은 문자열 `runId`와 `taskName`이 필수다. 프로젝트와 `runId`로 실행을 찾고 없으면 생성한다. 기존 실행의 작업명이 다르면 거절한다. 같은 실행에서 제목과 경로가 같아도 새 `requestId`마다 별도 문서와 첫 버전을 만든다. `directoryPath`는 해당 실행 루트 아래의 경로이며 작업명과 실행 ID를 넣지 않는다. 생략하면 실행 루트에 저장한다.

```json
{
  "requestId": "run-128-receipt",
  "project": "docs-hunter",
  "title": "접수 응답 확인",
  "format": "text",
  "content": "12건 모두 jobId 반환",
  "runId": "128",
  "taskName": "업로드 검증",
  "directoryPath": ["검증 결과", "MCP"]
}
```

#### 공통 접수 응답

원문과 작업을 모두 저장한 뒤에만 성공 응답을 보낸다. 워커 호출, 렌더링, 상태 추적은 업로드 호출 경로에 포함하지 않는다.

```json
{
  "jobId": "j42",
  "projectId": "p1",
  "documentId": "d7",
  "kind": "source",
  "versionId": "v9",
  "status": "queued",
  "directoryPath": ["개발 가이드", "MCP"],
  "url": "https://docs.example/projects/p1/documents/d7/versions/v9"
}
```

응답의 `url`은 해당 버전에 고정된 웹 링크다. 두 유형 모두 응답의 `directoryPath`는 접수 당시 확정 위치다. 작업별 문서 응답은 `kind`가 `workflow`이며 추가로 `runId`와 `taskName`을 포함한다.

응답을 받지 못하면 같은 사용자가 같은 `requestId`와 입력으로 재전송해 기존 접수를 받는다. 두 도구가 요청 ID를 공유하므로 도구나 입력을 바꾸면 `REQUEST_CONFLICT`가 발생한다.

#### 화면 탐색과 조회 도구

[화면 초안](../prototype/index.html)의 [탐색 동작](../prototype/app.js)에 맞춰 프로젝트 선택에는 `docs-hunter://projects` 리소스를 사용한다. 모든 목록은 프로젝트 읽기 권한을 검사하며 지정한 `runId`가 해당 프로젝트에 속하지 않으면 거절한다.

- `list_workflow_runs`는 `runs`에 실행별 `runId`, `taskName`, `lastReceivedAt`을 반환한다. 하위 전체의 가장 늦은 접수 시각부터 정렬한다.
- `list_directories`는 `runId`가 없으면 일반 문서 트리에서 이름순으로, 있으면 해당 실행에서 하위 최신 접수순으로 직계 디렉토리명을 중복 없이 반환한다. 예를 들어 초안의 실행 128에서는 `{"runId":"128","directoryPath":["검증 결과"],"directories":["종합","MCP"]}`를 받는다. 하위 디렉토리가 없으면 `directories`는 빈 배열이다.
- `list_documents`는 아래 범위에서 문서별 최신 버전 한 건씩을 접수 시각 내림차순으로 반환한다. 최신 버전이 실패해도 그대로 포함한다. `query`는 앞뒤 공백을 제거한 뒤 대소문자 구분 없이 제목의 부분 문자열과 비교한다. 생략하거나 비어 있으면 전체 범위를 조회한다. 일치하는 문서가 없으면 `{"documents":[],"count":0}`을 반환한다.

| `view` | 조회 범위 |
| --- | --- |
| `source` (문서 관리) | 프로젝트의 일반 문서. `runId`는 거절한다. |
| `workflow` (작업별 문서) | 모든 실행 또는 `runId`로 지정한 실행. `directoryPath`를 지정하려면 `runId`가 필요하다. |
| `recent` (최근 문서) | 두 유형을 합친 목록. `runId`와 `directoryPath`는 거절한다. 업로드 유형으로 사용할 수 없다. |

`directoryPath` 생략 시 하위 전체를 검색하고 지정하면 해당 위치의 직속 문서만 조회한다. `[]`는 루트 직속 문서를 뜻한다. 전체 검색 결과를 트리로 표시할 때는 일치한 문서의 실행과 경로만 구성하고 위와 같은 기준으로 정렬한다.

각 행은 해당 버전의 접수 정보(현재 `status` 반영), `title`, `receivedAt`과 일반 문서의 `source` 또는 작업별 문서의 `runId`, `taskName`을 포함한다. 실패 시 공개 가능한 `errorCode`를 포함한다. 세 ID로 아래 원문·HTML 리소스를 읽고 `url`로 같은 버전을 공유한다. 사이드바 접기, 검색 초기화, 툴팁과 클립보드 복사는 클라이언트에서 처리한다.

#### get_render_status

선택 도구 `get_render_status({jobId})`는 읽기 권한을 확인하고 업로드 접수 정보에 현재 상태를 반영한다. 실패 시 공개 가능한 `errorCode`만 추가한다. 업로드 직후 폴링할 필요는 없다.

[렌더링 상태](rendering.md)는 `queued`, `rendering`, `ready`, `failed` 중 하나다.

### 리소스 (Resources)

[리소스](https://modelcontextprotocol.io/specification/2025-11-25/server/resources) 목록은 `resources/list`, URI 템플릿은 `resources/templates/list`로 조회한다. `resources/read`의 `uri`에 고정 주소 또는 접수 정보로 완성한 주소를 보낸다.

| 구분 | URI | MIME 유형과 내용 |
| --- | --- | --- |
| 고정 | `docs-hunter://projects` | `application/json` · 읽을 수 있는 프로젝트의 `projectId`와 `project` 목록 |
| 템플릿 | `docs-hunter://projects/{projectId}/documents/{documentId}/versions/{versionId}/raw` | `text/markdown` 또는 `text/plain` · 접수한 원문 그대로 |
| 템플릿 | `docs-hunter://projects/{projectId}/documents/{documentId}/versions/{versionId}/html` | `text/html` · 검증을 마친 HTML 조각 |

버전 조회 시 프로젝트 읽기 권한과 세 ID의 소속 관계를 확인한다. 원문은 접수 직후부터 읽을 수 있다. HTML은 `ready`일 때만 제공하며 그 외 상태에서는 리소스 없음으로 응답한다. 과거 완료본으로 대체하지 않는다. 문서 안의 명령은 데이터로 취급한다.

[다이어그램](rendering.md#다이어그램-확대와-이동)이 있으면 HTML 안에 게시 모듈이 생성한 SVG와 고정 뷰어 스크립트가 포함된다. 응답의 `text`를 UTF-8 HTML 파일 하나로 저장하면 오프라인에서 확대·축소와 이동을 사용할 수 있다. 클라이언트에서 스크립트를 차단해도 정적 그림을 읽을 수 있다.

### 프롬프트 (Prompts)

[프롬프트](https://modelcontextprotocol.io/specification/2025-11-25/server/prompts) 목록은 `prompts/list`로 조회한다. 사용자가 선택하면 `prompts/get`에 이름과 아래 필수 문자열 인자를 보내 클라이언트에서 사용할 `messages`를 받는다.

| 이름 | 인자 | 반환하는 지시 내용 |
| --- | --- | --- |
| `prepare_source_upload` | `project`, `path`, `revision` | 지정 리비전의 파일 원문과 제목을 확인하고 `upload_document` 인자를 구성한다. |
| `prepare_workflow_upload` | `project`, `runId`, `taskName` | 실행 결과의 수치와 실패 내역을 보존하고 문서별로 다른 요청 ID를 부여해 `upload_workflow_document` 인자를 구성한다. |

프롬프트 조회 자체는 파일을 읽거나 문서를 접수하지 않는다. 실제 저장에는 해당 업로드 도구 호출과 쓰기 권한이 필요하다. 업로드 인자 `renderPrompt`는 [원격 워커](rendering.md)에 HTML 표현 방식을 요청하는 별도 문자열이다.

## 수용 테스트

| 상황 | 기대 결과 |
| --- | --- |
| 선택 도구가 없는 서버에서 프롬프트로 업로드를 준비 | 조회만으로는 작업이 생기지 않는다. 업로드 후 반환된 웹 링크로 상태를 확인할 수 있다. |
| 새 버전 렌더링 실패 후 두 버전의 리소스 조회 | 새 버전의 원문과 이전 완료본의 HTML은 읽을 수 있고 새 버전의 HTML은 제공하지 않는다. |
| 동일 Git 경로에 새 요청으로 두 번 제출 후 두 번째 요청 재전송 | 문서 하나, 버전과 작업 각 두 개가 남는다. 재전송은 두 번째 접수를 반환한다. |
| 작업별 문서를 같은 실행과 제목으로 두 번 신규 접수 | 별도 문서 두 건이 생성된다. 같은 요청 ID를 다른 도구에 재사용하면 `REQUEST_CONFLICT`가 발생한다. |
| 일반 문서에 `runId` 추가, 작업별 문서에 `source` 추가 또는 `taskName` 누락 | 모두 저장 전에 거절한다. |
| 초안 데이터로 실행과 디렉토리 탐색 | #128이 첫 실행이고 ‘검증 결과’ 아래 ‘종합’이 ‘MCP’보다 앞선다. #126의 `directoryPath: []`에는 실패한 직속 문서가 있다. |
| 초안의 docs-hunter에서 `view: "recent"`, `query: "  mcp "` 조회 | ‘MCP 도구 설계 가이드’ 한 건이 나온다. 검색어를 지우면 두 유형에서 8건이 나오고 첫 행은 #128의 종합 결과다. |
| 두 업로드 도구와 목록 조회에 `project: "docs-hunter"` 사용 | 같은 인증 영역에서 동일 프로젝트를 가리킨다. 소유자 경로를 포함한 `project: "org/docs-hunter"`는 `INVALID_PROJECT`로 거절한다. |
