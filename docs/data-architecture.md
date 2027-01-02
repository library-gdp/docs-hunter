# docs-hunter 데이터 아키텍처

docs-hunter는 **PostgreSQL에서 버전과 게시 상태를 확인하고 공유 볼륨에서 해당 버전의 원문과 HTML을 읽는다.** 일반 문서의 편집 원본은 Git에 있다. 서비스는 업로드 시 받은 내용을 버전별로 보관하므로 이후 Git 파일이 바뀌어도 기존 링크의 원문은 그대로다.

예를 들어 `docs/mcp.md`를 두 번 새로 접수하면 문서 하나에 버전 두 개가 생긴다. 두 번째 버전의 렌더링을 세 번 시도해도 버전은 두 개다. 두 번째 버전의 **작업 한 건에 시도 세 건**이 연결된다.

## 저장소와 쓰기 주체

[원격 서비스](architecture.md)의 앱, 워커, Codex는 같은 PostgreSQL과 `documents` 볼륨을 공유한다. [운영 Compose](../deploy/compose.yaml)는 세 컨테이너 모두에 이 볼륨을 `/var/lib/documents`로 마운트한다.

| 구성 요소 | 기록하는 데이터 | 주요 조회 기준 |
| --- | --- | --- |
| [공통 인증 라이브러리](../packages/auth/src/schema.sql) | 계정과 로그인 시도 제한, OAuth 클라이언트·인가 절차·로그인·코드·토큰 | 계정의 인증 영역, 토큰 해시와 대상, 범위, 만료·철회 시각 |
| [문서 서비스](../packages/data/src/index.ts) | 프로젝트 및 권한, 실행, 문서, 버전, 원문 파일과 최초 작업 | 프로젝트와 문서의 소속, 문서별 버전 순번 |
| [워커](../apps/worker/src/queue.ts) | 작업 선점, 임대, 시도 이력, 만료 복구와 세션 정리 예약 | 배정 가능 시각, 임대 만료 시각, 정리 예정 시각 |
| [Codex 문서 MCP](../apps/codex/agents/mcp/documents.ts)와 [게시 모듈](../packages/renderer/src/publication.ts) | 시도별 검증된 HTML, 작업의 게시·재대기·실패 상태 | 배정된 시도 ID, 현재 시도 번호와 유효한 임대 |

웹과 MCP는 [토큰 검증](../packages/auth/src/tokens.ts)으로 얻은 `auth_accounts.id`와 `realm`을 사용한다. `project_access.user_id`와 `jobs.user_id`는 이 계정 ID를 문자열로 저장하며 계정 테이블에 대한 외래 키는 없다. [접근 검사](../packages/data/src/access.ts)는 토큰 범위와 해당 인증 영역의 프로젝트 권한을 모두 확인하고, 접수나 조회 트랜잭션이 끝날 때까지 권한 행에 공유 잠금을 유지한다.

## 문서와 렌더링의 관계

아래는 [문서 스키마](../packages/data/migrations/1798156800000_documents.sql)와 [워커 스키마](../apps/worker/migrations/1798156800001_worker.sql)에 접수 트랜잭션이 보장하는 관계를 더한 그림이다.

```mermaid
erDiagram
    projects ||--o{ project_access : "사용자별 권한"
    projects ||--o{ workflow_runs : "실행"
    projects ||--o{ documents : "소속 문서"
    workflow_runs |o--o{ documents : "작업별 문서만 연결"
    documents ||--|{ versions : "접수 이력"
    versions ||--|| jobs : "렌더링 작업"
    jobs ||--o{ render_attempts : "시도 이력"
```

| 테이블 | 식별과 제약 |
| --- | --- |
| `projects`, `project_access` | `(realm, name)`은 유일하다. `(project_id, user_id)`마다 `can_read`와 `can_write`를 따로 둔다. |
| `workflow_runs` | 기본 키는 `(project_id, run_id)`다. 기존 실행에 다른 `task_name`을 제출하면 거절한다. |
| `documents` | `source`는 `(project_id, path)`로 재사용하고 `run_id`는 NULL이다. `workflow`는 `path`가 NULL이고 `(project_id, run_id)`로 실행을 참조하며 새 접수마다 별도 문서를 만든다. |
| `versions` | `(document_id, seq)`는 유일하고 순번은 1부터 시작한다. 제목, 형식, Git 리비전, 논리 경로, 렌더링 요청과 접수 시각을 버전별로 저장한다. |
| `jobs` | `version_id`는 유일하다. `(realm, user_id, request_id)`도 두 업로드 도구와 모든 프로젝트에 걸쳐 유일하다. 상태와 현재 시도 번호를 관리한다. |
| `render_attempts` | `(job_id, number)`는 유일하다. 시도마다 별도 UUID와 공급자를 기록하고 정리가 필요할 때 `cleanup_at`을 설정한다. |

## 접수와 파일 저장

1. [접수 모듈](../packages/data/src/submit.ts)은 쓰기 권한을 확인한 뒤 호출자의 요청 ID로 기존 작업을 찾는다. 도구명과 검증된 입력 전체로 계산한 SHA-256 지문과 프로젝트가 일치하면 최초 접수 응답(`queued`)을 돌려준다. 현재 상태는 [상태 조회 도구](mcp.md#get_render_status)로 확인한다. 다른 입력이면 `REQUEST_CONFLICT`다. 동시 요청이 유일 제약에 걸리면 해당 트랜잭션을 롤백하고 기존 접수를 다시 확인한다.
2. 일반 문서는 Git 경로로 행을 생성하거나 잠근 뒤 직전 `seq`에 1을 더한다. `directoryPath`를 생략하면 직전 위치를 계승하고, 최초 접수라면 Git 상위 경로를 쓴다. 작업별 문서의 기본 위치는 실행 루트다. 명시한 `[]`는 루트를 뜻한다.
3. 같은 트랜잭션에서 버전과 `queued` 작업을 등록하고 원문을 임시 파일에 쓴 뒤 이름을 바꿔 확정한다. DB 커밋이 끝나면 버전 링크를 반환한다. 원문은 이때부터 읽을 수 있다.

[파일 참조 함수](../packages/data/src/files.ts)는 DB의 프로젝트 ID, 문서 유형, 버전의 `directory_path`와 ID로 경로를 계산한다. HTML에는 시도 번호도 포함한다.

```text
DOCUMENT_ROOT/<project_id>/{normal-document,task-document}/
  raw/<directory_path>/<version_id>.txt
  rendered/<directory_path>/<version_id>.<attempt>.html
```

`normal-document`는 일반 문서, `task-document`는 작업별 문서다. 디렉터리 이름 하나가 240바이트를 넘거나 슬래시로 이은 경로가 2,048바이트를 넘으면 물리 경로의 디렉터리 부분을 `_`와 해시값으로 대체한다. DB에는 원래 배열을 유지하므로 탐색 트리에는 사용자가 지정한 경로가 표시된다.

## 게시와 조회

워커는 `available_at`이 지난 `queued` 작업을 같은 프로젝트에서 최대 10건씩 선점한다. `FOR UPDATE SKIP LOCKED`로 잠긴 행을 건너뛰고, 한 SQL 문에서 `rendering` 전환과 `attempt` 증가, `lease_until` 설정, 시도 행 생성을 마친다.

| 상황 | 작업과 파일에 미치는 영향 |
| --- | --- |
| 게시 성공 | 게시 모듈이 현재 시도와 임대를 확인하고 작업 행을 잠근다. 검증된 HTML을 시도별 파일에 기록한 뒤 임대가 여전히 유효할 때만 `ready`로 바꾼다. |
| 시간 초과, 공급자 일시 장애, 임대 만료 | `attempt - deploy_interruptions`가 [설정](../docs-hunter.yaml)의 `max_attempts`보다 작으면 2초 뒤 다시 선점할 수 있다. 한도에 도달하면 `failed`로 남긴다. |
| 일반 배포 중단 | 워커와 Codex를 멈춘 뒤 진행 중인 작업을 즉시 대기열로 돌리고 `deploy_interruptions`를 늘린다. 다음 시도에서 새 번호를 사용하므로 늦게 도착한 결과가 게시본을 덮어쓸 수 없다. |
| HTML 검증 실패 | `UNSAFE_HTML`로 실패하고 원문을 유지한다. 웹과 MCP에는 허용된 오류 코드만 전달한다. 내부 진단용 `jobs.failure_reason`은 공개하지 않는다. |

[문서 서비스](../packages/data/src/index.ts)는 목록을 만들 때 문서마다 [가장 큰 `seq`](../packages/data/src/rows.ts)를 선택하고 접수 시각 내림차순으로 정렬한다. 앞의 예에서 두 번째 버전이 실패해도 목록에는 그 실패가 표시된다. 첫 번째 버전이 완료됐다면 해당 고정 링크에서 계속 HTML을 읽을 수 있다. 상세 조회는 프로젝트·문서·버전의 소속을 검증하고 요청한 버전이 `ready`일 때만 현재 시도 번호의 HTML을 읽는다.

## 보존과 복구

- **문서와 작업**의 자동 삭제 기한은 [제품 요구사항](requirements.md)에서 정하지 않았다. 세션 정리는 렌더링 실행 환경을 회수하며 문서 이력은 유지한다. [인증 데이터 정리](../packages/auth/src/issuer.ts)는 만료된 인가 절차, 코드, 로그인과 로그인 시도 제한 기록을 대상으로 한다.
- **DB와 문서 볼륨은 같은 복구 시점으로 백업한다.** 파일 교체와 DB 커밋은 서로 독립적이어서 커밋 실패나 임대 만료 후 참조되지 않는 파일이 남을 수 있다. 복원 후 모든 버전의 원문과 `ready` 작업의 현재 시도 HTML을 DB에서 계산한 경로로 읽어 대조한다.
- **기존 DB의 본문을 볼륨으로 옮길 때**는 쓰기를 멈추고 [운영 전환 절차](../deploy/README.md#문서-볼륨으로-첫-전환)를 따른다. [이관 코드](../packages/data/migrations/1798156800002_volume.mjs)가 파일을 기록하고 `versions.content`와 `versions.html`을 삭제한다. [전후 검사](../packages/data/src/volume-check.mjs)는 경로와 본문으로 계산한 지문을 비교한다. 이전 앱으로 복구하려면 해당 열을 포함한 이관 전 DB 백업이 필요하다.
