# Codex 컨테이너와 렌더링 하네스

[Compose](../deploy/compose.yaml)는 신뢰된 단일 호스트에서 앱, 워커와 Codex를 실행한다. 세 서비스 모두 PostgreSQL의 외부 네트워크 `docs-hunter-net`과 `documents` 볼륨을 공유한다. 워커와 Codex는 추가로 내부망 `codex-api`에 연결한다. 게이트웨이는 모든 인터페이스의 8080 포트에서 수신하므로 DB 네트워크에서도 접근할 수 있다. 호스트에는 게시하지 않는다. 신뢰할 수 없는 컨테이너를 이 네트워크에 연결하지 않는다.

```mermaid
flowchart LR
    App -->|접수 및 권한 확인| DB[(PostgreSQL)]
    App <-->|원문 저장 및 버전 조회| FS[(documents)]
    W[워커] <-->|최대 10건 선점 및 만료 복구| DB
    W -->|시도 ID와 원문 참조| G
    subgraph Codex
      G[게이트웨이] --> SDK[Codex SDK와 CLI]
      SDK -->|stdio| M[문서 MCP]
    end
    M <-->|원문 읽기 및 HTML 게시| FS
    M -->|문서별 상태 갱신| DB
```

## 이미지와 하네스

[Dockerfile](../deploy/Dockerfile)은 [apps/codex/agents/](../apps/codex/agents/) 전체를 Codex 이미지의 `/srv/apps/codex/agents/`에 복사한다. 컨테이너의 기본 작업 디렉터리와 모든 렌더링 세션의 프로젝트 루트가 이 경로다. 하네스를 바꾸면 Codex 이미지를 다시 빌드한다. 앱 이미지에는 하네스와 Codex SDK·CLI를 넣지 않는다.

| 프로젝트 안의 경로 | 역할 |
|---|---|
| [AGENTS.md](../apps/codex/agents/AGENTS.md) | 문서별 읽기·게시 순서와 입력 처리 지침 |
| [.agents/skills/render/SKILL.md](../apps/codex/agents/.agents/skills/render/SKILL.md) | 게이트웨이가 `$render`로 호출하는 HTML 렌더링 스킬 |
| [.agents/skills/render/scripts/diagram-viewer.js](../apps/codex/agents/.agents/skills/render/scripts/diagram-viewer.js) | 다이어그램의 확대·축소, 이동과 전체 보기를 처리하는 브라우저 스크립트 |
| [.codex/agents/reviewer.toml](../apps/codex/agents/.codex/agents/reviewer.toml) | 명시적으로 검토를 요청할 때 사용할 서브에이전트 |
| [.codex/config.toml](../apps/codex/agents/.codex/config.toml) | 프로젝트의 서브에이전트 설정과 문서 MCP 실행 명령 |
| [mcp/documents.ts](../apps/codex/agents/mcp/documents.ts) | 문서 읽기와 결과 게시를 담당하는 stdio MCP 서버 |

Codex CLI 0.180.0이 프로젝트에서 지침, 스킬, 서브에이전트와 MCP 설정을 직접 찾는다. 스킬과 서브에이전트를 추가할 때는 같은 구조로 파일을 넣는다. 새 MCP 서버는 프로젝트의 `.codex/config.toml`에 등록한다. [이미지 검사](../deploy/check-images.sh)가 숨김 디렉터리까지 원본과 재귀 비교한다. 이 디렉터리에 비밀값과 개인 설정을 넣지 않는다.

다이어그램 뷰어는 렌더링 스킬의 `scripts/` 디렉터리를 로컬 패키지 `@hunter/diagram-viewer`로 설치해 게시 모듈과 웹이 공유한다. 이미지 빌드 시 의존성 설치 단계에만 하네스를 읽기 전용으로 마운트한다. 앱에는 뷰어 패키지만 남고 Codex 이미지에는 하네스 전체도 복사한다. 뷰어 변경 시 두 이미지를 함께 다시 빌드한다.

## 세션 격리

- [게이트웨이](../apps/codex/src/codex.ts)는 실행할 때만 하네스 경로를 신뢰하며 상위 저장소의 설정을 탐색하지 않는다. 전용 비루트 계정의 파일 기반 ChatGPT 로그인 디렉터리는 `CODEX_HOME`에 별도 마운트한다. 사용자 설정, 메모리, 셸, 웹 검색과 이미지 도구를 끈다.
- 세션은 같은 프로젝트를 읽기 전용으로 사용하고 각자 별도 `HOME`을 받는다. 게이트웨이는 DB 주소와 배정 목록을 tmpfs의 0700 디렉터리에 0600 파일로 기록한다. MCP는 `HUNTER_SESSION` 환경 변수로 그 파일의 경로를 받는다. 모델에 보내는 작업 요청에는 스킬 이름과 문서 인덱스만 넣는다.
- [문서 MCP](../apps/codex/agents/mcp/documents.ts)는 세션에 배정된 인덱스로만 동작한다. 임의 SQL이나 파일 경로를 받지 않는다. 원문은 DB에서 재구성한 경로와 대조하고 분할해서 읽는다. 출력은 공통 HTML 검증을 통과해야 한다.
- 비대화형 CLI는 `approvalPolicy: "never"`로 실행하므로 승인 대화가 필요한 호출은 도구에 도달하기 전에 거절된다. [렌더링 프로젝트 설정](../apps/codex/agents/.codex/config.toml)은 `documents` 서버의 `read_document`와 `finish_document`만 노출하고 두 도구에 각각 [`approval_mode = "approve"`](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)를 지정한다. 셸과 네트워크 제한, 읽기 전용 샌드박스는 그대로 유지한다.
- 묶음의 첫 시도 ID로 세션의 `HOME`을 식별해 해당 CLI 프로세스와 임시 디렉터리만 회수한다. 동시 실행은 8세션으로 제한한다. CPU 2개, 메모리 4 GiB, PID 1024개와 tmpfs 256 MiB는 초기 상한이다.

## 통신과 복구

[내부 API](agent-api.md)와 [작업 전이](rendering.md)를 참조한다. 워커는 접수 응답 이후 연결을 닫는다. 세션은 워커의 생존 여부와 무관하게 각 문서를 게시한다. 종료 시 미완료 건만 일시 장애로 처리한다. 컨테이너가 중단되면 워커가 임대 만료 후 복구한다. 네트워크 단절 시 모델 호출의 정확히 한 번 실행은 보장하지 않는다.

[운영 절차](../deploy/README.md)에 따라 DB와 문서 볼륨을 함께 백업한다. 모의 인수 환경은 별도 DB와 볼륨을 사용하며 운영 로그인에 접근하지 않는다.

Linux에서 `TEST_DATABASE_URL`을 지정하면 [게시 회귀 테스트](../apps/codex/test/documents.test.ts)가 실제 Codex CLI와 로컬 모의 응답 서버로 작업별 문서를 읽고 게시한다. 원문이 도구 응답에 포함되고, 해당 버전이 `ready`로 바뀌며 HTML을 조회할 수 있는지 검사한다.
