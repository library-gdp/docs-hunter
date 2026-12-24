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
  "source": { "path": "docs/api.md", "revision": "a1b2c3d" }
}
```

- 공통 필드는 예시에서 `source`를 제외한 전체다. 형식은 `markdown` 또는 `text`다. 빈 본문과 알 수 없는 종류는 거절한다.
- `source` 유형은 저장소 상대 경로와 원본 리비전이 필요하다. 절대 경로와 상위 경로 이동을 거절한다. 미커밋 결과는 `workflow`로 제출하며 이때 `source` 대신 `runId`를 보낸다.
- 응답 예시는 아래와 같다. 원문과 작업의 영속화가 끝나면 응답한다. 워커 호출, 렌더링, 상태 추적은 업로드 호출 경로에 포함하지 않는다.

```json
{
  "jobId": "j42",
  "projectId": "p1",
  "documentId": "d7",
  "versionId": "v9",
  "status": "queued",
  "url": "https://docs.example/projects/p1/documents/d7/versions/v9"
}
```

선택 도구 `get_render_status({jobId})`는 읽기 권한을 확인하고 같은 구조에 현재 상태를 채운다. 실패 시 공개 가능한 `errorCode`만 추가한다. 업로드 직후 폴링할 필요는 없다.

## 저장소 식별

클라이언트가 대상 저장소의 정식 원격 주소에서 호스트와 네임스페이스 전체, 저장소 이름을 추출해 보낸다. 예를 들어 B의 `git@github.com:org/A.git`과 C의 `https://github.com/org/A.git`은 모두 `github.com/org/A`를 제출한다. 호스트만 소문자로 만들고 끝의 슬래시와 .git 접미사를 제거한다. 경로 대소문자는 보존하고 비표준 포트는 포함한다.

서버는 정규 형식을 재검사한다. 사용자 정보, 쿼리, 로컬 경로, 빈 경로 조각, 상대 경로 조각은 거절한다. 저장소를 특정할 수 없으면 `INVALID_REPOSITORY`를 반환한다. worktree 디렉토리, 브랜치, 커밋은 키에 넣지 않는다. 포크는 별도 프로젝트다. 별칭이나 이전된 주소의 자동 병합은 지원하지 않는다. 제출된 이름 자체가 접근 권한을 부여하지 않는다.

## 저장 및 조회

초기안은 단일 관계형 DB의 작업 테이블을 큐로 사용한다. 이 방식은 접수와 작업 등록을 한 번에 커밋할 수 있다.

| 레코드 | 키 및 제약 |
| --- | --- |
| Project | ID, 인증 영역과 정규 저장소 이름의 유일 조합 |
| Document | ID, 프로젝트 ID, 종류. source는 프로젝트 내 경로 유일, workflow는 실행 ID를 기록하고 매 접수마다 생성 |
| Version | ID, 문서 ID, 문서별 증가 순번, 제목, 원문, 형식, 리비전 또는 실행 ID, 접수 시각, 검증된 HTML |
| Job | ID, 버전 ID 유일, 상태, 시도 번호, 임대 만료 시각, 오류 코드, 호출자와 requestId의 유일 조합, 입력 지문 |

동일 호출자와 요청 ID에 대해 입력이 같으면 기존 작업을 반환하고 다르면 `REQUEST_CONFLICT`로 거절한다. 동시 요청이 유일 제약에 걸리면 해당 트랜잭션 전체를 롤백하고 기존 접수를 조회한다. 저장 실패 시 성공 응답을 보내지 않는다.

웹은 접근 가능한 프로젝트만 나열한다. 목록에는 문서별 가장 큰 순번의 상태를 표시하고 상세에서는 버전별 원문과 완료된 HTML을 조회한다. 완료 순서가 뒤집혀도 최신 접수 순번은 바뀌지 않는다. 모든 조회에서 프로젝트, 문서, 버전의 소속 관계를 검증한다. [워커 설계](rendering.md)에 게시 조건을 정의한다.
