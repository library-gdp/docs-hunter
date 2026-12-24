# 원격 서비스와 MCP 계약

아래 도구 이름, 저장 구조와 URL은 초기 구현 제안이다. 클라이언트와 서비스는 파일 시스템이나 에이전트 세션을 공유하지 않는다.

```mermaid
flowchart LR
  C[로컬 에이전트 / MCP Client] -->|HTTPS로 원문 전송| M
  subgraph docs-hunter
    M[MCP 서버] -->|접수 트랜잭션| D[(원문 · 작업 · 결과)]
    W[워커] -->|작업 선점 및 결과 기록| D
    W --> S[렌더링 SDK]
    V[웹 API] -->|권한 확인 후 조회| D
  end
  U[브라우저] --> V
```

## 도구

`upload_document`의 인자 예시다. MCP 서버는 인증된 호출자의 프로젝트 쓰기 권한, 필수 필드, UTF-8 본문 크기 제한을 검사한다. 잘못된 입력은 작업 생성 전에 거절한다.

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
- 원본의 선택 인자 `folderPath`는 프로젝트 루트부터의 폴더명 배열이다. 빈 배열은 루트다. 각 이름은 공백만인 값, 빈 문자열, 점 하나나 둘, 슬래시와 역슬래시를 허용하지 않는다. 없는 폴더는 접수 시 자동으로 구성한다. 최초 생략 시 Git 파일의 상위 경로를 쓰며 이후 생략 시 현재 위치를 유지한다. 새 접수에서 명시적으로 변경하면 같은 문서가 이동하고 버전 링크는 유지된다.
- `workflow`는 `source`와 `folderPath`를 받지 않는다. 대신 `"runId": "128", "taskName": "업로드 검증"`처럼 비어 있지 않은 실행 ID와 작업명을 보낸다. 한 실행의 문서마다 다른 `requestId`를 쓴다. 같은 프로젝트와 실행 ID에 다른 작업명은 거절한다.
- 두 유형 모두 MCP Client 에이전트가 선택 문자열 `renderPrompt`로 HTML 표현 규칙을 요청할 수 있다. 공백뿐이거나 UTF-8 기준 4 KiB를 넘으면 거절한다. 생략하면 기본 지시문만 사용한다.
- 응답 예시는 아래와 같다. 원문과 작업의 영속화가 끝나면 응답한다. 워커 호출, 렌더링, 상태 추적은 업로드 호출 경로에 포함하지 않는다.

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

원본 응답의 `folderPath`는 접수 당시 확정 위치다. 검증 응답은 대신 `runId`와 `taskName`을 포함한다.

`list_folders({repository, folderPath})`는 프로젝트 읽기 권한과 같은 경로 규칙을 확인한 뒤 현재 원본 위치에서 직계 하위 폴더명을 중복 없이 정렬해 반환한다. 루트 조회 예시는 `{"folderPath": [], "folders": ["개발 가이드"]}`다. 클라이언트는 반환된 이름을 경로에 추가해 내려가거나 새 경로를 바로 업로드에 지정한다. 하위 폴더가 없으면 빈 목록을 반환한다.

선택 도구 `get_render_status({jobId})`는 읽기 권한을 확인하고 같은 구조에 현재 상태를 채운다. 실패 시 공개 가능한 `errorCode`만 추가한다. 업로드 직후 폴링할 필요는 없다.

## 저장소 식별

클라이언트가 대상 저장소의 정식 원격 주소에서 호스트와 네임스페이스 전체, 저장소 이름을 추출해 보낸다. 예를 들어 B의 `git@github.com:org/A.git`과 C의 `https://github.com/org/A.git`은 모두 `github.com/org/A`를 제출한다. 호스트만 소문자로 만들고 끝의 슬래시와 .git 접미사를 제거한다. 경로 대소문자는 보존하고 비표준 포트는 포함한다.

서버는 정규 형식을 재검사한다. 사용자 정보, 쿼리, 로컬 경로, 빈 경로 조각, 상대 경로 조각은 거절한다. 저장소를 특정할 수 없으면 `INVALID_REPOSITORY`를 반환한다. worktree 디렉토리, 브랜치, 커밋은 키에 넣지 않는다. 포크는 별도 프로젝트다. 별칭이나 이전된 주소의 자동 병합은 지원하지 않는다. 제출된 이름 자체가 접근 권한을 부여하지 않는다.

## 저장 및 조회

초기안은 단일 관계형 DB의 작업 테이블을 큐로 사용한다. 이 방식은 접수와 작업 등록을 한 번에 커밋할 수 있다.

| 레코드 | 키 및 제약 |
| --- | --- |
| Project | ID, 인증 영역과 정규 저장소 이름의 유일 조합 |
| WorkflowRun | 프로젝트 ID와 runId의 유일 조합, 작업명 |
| Document | ID, 프로젝트 ID, 종류. source는 프로젝트 내 Git 경로 유일, workflow는 WorkflowRun을 참조하고 매 접수마다 생성 |
| Version | ID, 문서 ID, 문서별 증가 순번, 제목, 원문, 형식, 리비전 또는 실행 ID, 서버 접수 시각, 확정 folderPath(원본), renderPrompt, 검증된 HTML |
| Job | ID, 버전 ID 유일, 상태, 시도 번호, 임대 만료 시각, 오류 코드, 호출자와 requestId의 유일 조합, 입력 지문 |

입력 지문에는 폴더 지정 여부와 값, 실행 ID와 작업명, 렌더링 프롬프트도 포함한다. 동일 호출자와 요청 ID에 대해 입력이 같으면 기존 작업을 반환하고 다르면 `REQUEST_CONFLICT`로 거절한다. 동시 요청이 유일 제약에 걸리면 해당 트랜잭션 전체를 롤백하고 기존 접수를 조회한다. 저장 실패 시 성공 응답을 보내지 않는다.

원본 트리는 최신 버전의 확정 경로로 구성한다. 검증은 프로젝트 내 실행 ID로 묶고 최대 접수 시각 내림차순으로 정렬한다. 그룹 안의 문서와 최근 문서도 접수 시각 내림차순이다.

웹은 접근 가능한 프로젝트만 나열한다. 목록에는 문서별 가장 큰 순번의 상태를 표시하고 상세에서는 버전별 원문과 완료된 HTML을 조회한다. 완료 순서가 뒤집혀도 최신 접수 순번은 바뀌지 않는다. 모든 조회에서 프로젝트, 문서, 버전의 소속 관계를 검증한다. [워커 설계](rendering.md)에 게시 조건을 정의한다.
