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

## 이미지와 격리

[Dockerfile](../deploy/Dockerfile)은 Node 24.20.0 기반의 두 이미지를 빌드한다. 앱 이미지에는 SDK와 CLI를 넣지 않는다. Codex 이미지에는 [하네스](../apps/codex/agents), SDK 0.180.0과 네이티브 CLI를 넣는다. 전용 비루트 계정의 파일 기반 ChatGPT 로그인 디렉터리만 Codex에 읽기·쓰기로 연결한다. 운영 계정 재인증과 토큰 갱신은 배포 환경에서 확인한다.

- [하네스 설정](../apps/codex/agents/harness.ts)이 AGENTS.md와 render 스킬을 개발자 지침으로 읽고 세션마다 전용 stdio MCP를 설정한다. reviewer 서브에이전트는 정의만 포함한다. 고정된 세션 수와 문서 접근 범위를 유지하기 위해 자동 위임을 끈다.
- CLI는 임시 디렉터리에서 읽기 전용으로 실행한다. 사용자 설정, 메모리, 셸, 웹 검색과 이미지 도구를 끈다. DB 주소와 배정 목록은 tmpfs의 0700 디렉터리에 0600 파일로 제공하고 종료 후 제거한다. 모델 입력에는 문서 인덱스만 전달한다.
- [문서 MCP](../apps/codex/agents/mcp/documents.ts)는 세션에 배정된 인덱스로만 동작한다. 임의 SQL이나 파일 경로를 받지 않는다. 원문은 DB에서 재구성한 경로와 대조하고 분할해서 읽는다. 출력은 공통 HTML 검증을 통과해야 한다.
- 임시 디렉터리와 프로세스는 묶음의 첫 시도 ID를 기준으로 회수한다. 동시 실행은 8세션으로 제한한다. CPU 2개, 메모리 4 GiB, PID 1024개와 tmpfs 256 MiB는 초기 상한이다.

## 통신과 복구

[내부 API](agent-api.md)와 [작업 전이](rendering.md)를 참조한다. 워커는 접수 응답 이후 연결을 닫는다. 세션은 워커의 생존 여부와 무관하게 각 문서를 게시한다. 종료 시 미완료 건만 일시 장애로 처리한다. 컨테이너가 중단되면 워커가 임대 만료 후 복구한다. 네트워크 단절 시 모델 호출의 정확히 한 번 실행은 보장하지 않는다.

[운영 절차](../deploy/README.md)에 따라 DB와 문서 볼륨을 함께 백업한다. 모의 인수 환경은 별도 DB와 볼륨을 사용하며 운영 로그인에 접근하지 않는다.
