# 렌더링 워커와 Codex 컨테이너 분리 제안

**상태 — 구현 전 설계안.** 기준 커밋은 `acbe763`이다. [현재 렌더링 구조](rendering.md)와 [Agent API](agent-api.md)는 이 제안이 구현되기 전까지 그대로 적용한다.

## 결정과 적용 조건

단일 Linux Docker Engine에서 기존 Compose에 `codex` 서비스를 추가한다. 워커는 PostgreSQL 작업과 HTML 게시를 계속 담당하고, 새 서비스는 렌더링 전용 HTTP API와 Codex SDK·CLI를 한 컨테이너에서 실행한다. 워커는 전용 Docker 네트워크에서 서비스 이름으로 게이트웨이의 `http://codex:8080`에 연결한다. 공유 통신 볼륨과 소켓 파일 권한 관리가 필요 없다.

이 선택으로 **호스트의 전용 파일 기반 로그인은 재사용하고 실행 환경은 이미지로 관리한다.** 호스트에서 실행 중인 Codex 프로세스, OS 키링, 개인 셸, 작업 트리까지 공유하지 않는다. 호스트 프로세스 실행이나 키링 접근이 필수라면 같은 API를 호스트 서비스로 배치하고 해당 계정의 키링 접근성을 먼저 확인한다.

문서 원문과 표현 요청만으로 HTML을 생성하는 현재 기능에는 호스트 저장소 접근이나 기존 대화 복원이 필요 없다. 외부 MCP·웹 API, 문서 상태, [화면](../prototype/index.html), DB 스키마는 유지한다.

## 현재 구조와 문제

[Compose](../compose.yaml)는 PostgreSQL 17, 마이그레이션, 인증, MCP, 웹, 워커를 구성한다. [Dockerfile](../Dockerfile)은 Node.js 24.20.0 기반이며 pnpm 워크스페이스의 TypeScript 워커는 pg로 작업을 선점하고 parse5로 HTML을 검사한다.

- 워커는 호스트의 Linux 실행 파일을 `/usr/local/bin/codex`에 읽기 전용으로, 전용 `CODEX_HOME`을 `/var/lib/codex`에 읽기·쓰기로 연결한다. 호스트 계정의 UID/GID도 워커에 적용한다.
- [Codex 어댑터](../packages/worker/src/codex.ts)는 로그인 상태를 확인하고 [셸 래퍼](../packages/worker/src/codex-exec.sh)를 거쳐 워커 안에서 CLI를 실행한다. [바인드 마운트](https://docs.docker.com/engine/storage/bind-mounts/)는 파일을 공유하며 프로세스 실행 위치는 워커다.
- 자식 프로세스의 환경 변수는 제한하지만 워커 자체에는 DB 접속 정보와 Codex 인증 디렉터리 접근 권한이 모두 있다. CLI의 CPU·메모리 사용과 장애도 워커에 영향을 준다.
- 정리는 같은 PID 네임스페이스의 Linux `/proc`에서 `codex exec`와 시도별 `--cd`를 찾는다. 컨테이너를 분리하면 이 책임도 Codex 쪽으로 옮겨야 한다.

## 공식 기능과 버전 제약

| 구성 요소 | 역할과 설계에 미치는 영향 |
|---|---|
| [OpenAI Node SDK](https://github.com/openai/openai-node) | Responses API 등 OpenAI API를 호출한다. 기존 로컬 Codex 로그인과 실행 정책을 그대로 사용하는 경로는 제공하지 않는다. |
| [Codex TypeScript SDK](https://developers.openai.com/codex/sdk/) | 로컬 스레드를 제어한다. [프로젝트 고정 버전 0.180.0](https://github.com/openai/codex/blob/rust-v0.180.0/sdk/typescript/src/exec.ts)은 자식 프로세스로 `codex exec`를 실행한다. `baseUrl`은 모델 API 주소이며 `codexPathOverride`는 실행 파일 경로다. |
| [Codex CLI](https://developers.openai.com/codex/noninteractive/) | 비대화형 실행, 저장한 로그인 사용, 임시 세션과 사용자 설정 제외를 지원한다. 현재 래퍼와 도구 제한을 우선 유지한다. |
| [Codex App Server](https://developers.openai.com/codex/app-server/) | JSON-RPC로 스레드와 턴을 제어한다. 기본 전송은 stdio다. Unix 도메인 소켓(UDS)에서도 WebSocket Upgrade가 필요하다. TCP WebSocket은 공식 문서에서 실험적·지원 대상 외로 명시한다. |

[SDK 개발 브랜치의 실행 코드](https://github.com/openai/codex/blob/main/sdk/typescript/src/cli.ts)는 턴마다 로컬 App Server를 stdio로 시작한다. 개발 브랜치와 배포된 안정 버전은 구분한다. 현재 래퍼는 첫 인자가 `exec`여야 하며 회수 로직도 같은 가정에 의존한다. **컨테이너 분리와 SDK 업그레이드를 별도 변경으로 진행한다.** 이후 App Server로 전환할 때는 도구 제한, 완료 판정, 취소, 프로세스 회수를 다시 검토한다.

## 대안 비교

아래는 단일 호스트 운영을 가정한 정성 평가다. 처리량과 비용을 실측하지 않았다.

| 방식 | 구현 복잡도 | 보안 경계 | 기존 코드 호환성·유지보수 | 확장성 |
|---|---|---|---|---|
| 워커 이미지에 CLI 포함 | 낮음 | 워커가 인증 파일에 접근 | 기존 코드 대부분 유지, 함께 배포 | 워커와 함께 확장 |
| SSH로 호스트 CLI 호출 | 중간 | SSH 키와 허용 명령 관리 필요 | 별도 래퍼, 경로 변환과 원격 취소 필요 | 원격 호스트 가능 |
| 호스트 게이트웨이 + UDS | 중간 | 호스트 계정 권한과 파일 접근 제한 필요 | SDK 재사용, 호스트 서비스 별도 배포 | 호스트별 관리 |
| App Server 컨테이너 직접 연결 | 중간~높음 | 명령 실행 등 넓은 API 노출 | JSON-RPC, 이벤트, 스레드 매핑 구현 필요 | UDS는 로컬, TCP는 인증·TLS와 지원 상태 검토 |
| **게이트웨이 + SDK 전용 컨테이너, 내부 HTTP** | **중간** | **렌더링과 회수만 허용** | **기존 어댑터 재사용, Compose로 배포** | **초기 단일 인스턴스, 다중 호스트 전환 시 TLS 필요** |
| 게이트웨이 + App Server stdio | 높음 | 제한된 외부 API 유지 | 게이트웨이 내부 프로토콜 처리 추가 | 스트리밍과 상세 제어에 유리 |
| 시도별 일회성 컨테이너 | 높음 | 작업별 격리, 별도 실행 제어 권한 필요 | 스케줄러와 인증 갱신 관리 필요 | 병렬 작업에 유리 |

전용 게이트웨이는 서비스 하나를 추가하는 대신 워커에서 SDK 버전과 인증 처리를 분리한다. 워커에 Docker 소켓을 제공하지 않는다. 여러 호스트로 확장할 때는 접근이 제한된 HTTPS와 상호 인증, 시도별 담당 인스턴스 식별 및 회수 라우팅을 먼저 설계한다.

## 배치와 권한

```mermaid
flowchart LR
    subgraph dc["Docker Compose"]
        MCP["MCP"] --> DB[("PostgreSQL")]
        Web["웹"] --> DB
        W["워커 · 큐 · HTML 검증"] <--> DB
        subgraph cx["codex 컨테이너"]
            G["렌더링 게이트웨이"] --> SDK["Codex SDK"]
            SDK --> CLI["네이티브 CLI"]
            CLI --> T["시도별 임시 디렉터리"]
        end
        W <-->|"codex-api · HTTP/JSON · TCP 8080"| G
    end
    H["호스트 전용 CODEX_HOME"] -->|"읽기·쓰기"| CLI
    CLI --> O["OpenAI"]
```

| 항목 | worker | codex |
|---|---|---|
| 이미지 | 기존 워커에서 SDK·CLI 제거 | 별도 빌드 대상과 `CODEX_IMAGE` 다이제스트 |
| 사용자 | 기존 이미지의 node 사용자 | 전용 로그인 파일 소유자의 UID/GID, 비루트 |
| 설정 | DB, 공통 YAML, `CODEX_GATEWAY_URL=http://codex:8080` | 전용 로그인 경로, HTTP 포트 8080, 고정 실행 정책 |
| 네트워크 | `default`(DB)와 `codex-api` | `codex-api`와 `codex-egress`(OpenAI), 호스트 포트 매핑 없음 |
| 작업 공간 | 호스트 작업 트리 미연결 | `/tmp` tmpfs에 시도별 0700 디렉터리 |

- 공통 `x-service`에는 DB 접속 정보, DB 의존성, 전체 YAML이 포함된다. 새 서비스는 이를 상속하지 않는다. 별도 네트워크만으로 외부 목적지가 제한되지는 않는다. 모델·인증 통신에 필요한 송신 정책과 에이전트 도구의 네트워크 제한을 구분한다.
- 초기에는 게이트웨이 한 개에서 렌더링 한 건씩 처리한다. 실행 중에도 취소 요청과 준비 상태 확인을 받을 수 있도록 별도의 HTTP 연결을 허용한다.
- `init: true`, 재시작 정책, CPU·메모리·PID·임시 공간 상한을 적용한다. 구체적인 자원값은 실제 부하 측정 후 결정한다. 호스트 PID 공유, 특권 모드, Docker 데몬 접근은 허용하지 않는다.

### Docker Compose 네트워크

[Compose 네트워킹](https://docs.docker.com/compose/how-tos/networking/)의 서비스 이름 조회를 사용한다. 아래는 기존 서비스 정의에 반영할 네트워크 관련 설정만 발췌한 예시다.

```yaml
services:
  worker:
    networks: [default, codex-api]
    environment:
      <<: *env
      CODEX_GATEWAY_URL: http://codex:8080
  codex:
    networks: [codex-api, codex-egress]

networks:
  default: {}
  codex-api:
    internal: true
  codex-egress: {}
```

- `codex-api`에는 워커와 Codex만 참여한다. 워커는 기존 DB 접근을 위해 `default`에도 명시적으로 연결한다. 웹·인증·MCP·DB는 `codex-api`에 연결하지 않는다.
- `codex-egress`에는 Codex만 연결해 외부 인증과 모델 요청 경로를 제공한다. 게이트웨이는 컨테이너의 TCP 8080에서 요청을 받되 Compose의 `ports`로 호스트에 게시하지 않는다. 컨테이너의 모든 인터페이스에서 수신하면 외부 통신용 네트워크에서도 수신하므로 이 네트워크를 다른 서비스와 공유하지 않는다.
- 평문 HTTP는 단일 신뢰 호스트를 전제로 한다. 네트워크 분리와 포트 미게시만으로 호출자 신원을 검증하거나 호스트 자체의 접근을 차단할 수 없다. 신뢰 경계가 달라지면 서비스 인증과 TLS를 먼저 적용한다.
- 컨테이너 교체로 연결이 끊어지면 워커는 끊긴 연결을 버리고 서비스 이름을 다시 조회해 `GET /readyz`로 복구를 확인한다. 이전 IP를 고정하거나 처리 여부가 불확실한 POST를 재전송하지 않는다.

## 인증과 작업 격리

[운영 가이드](../README.md)는 키링 없이 파일로 로그인한 전용 계정을 전제한다. [Codex 인증 문서](https://developers.openai.com/codex/auth/)에 따르면 저장 위치는 파일 또는 OS 자격 증명 저장소가 될 수 있고 ChatGPT 토큰은 사용 중 갱신된다.

1. 첫 전환에서는 기존 전용 `CODEX_HOME` 디렉터리만 Codex 컨테이너에 읽기·쓰기로 연결한다. `CODEX_BIN` 마운트는 제거한다. 동일 인증 상태를 쓰는 기존 워커와 신규 서비스를 동시에 운영하지 않는다.
2. 개인 홈, 인증 파일, 프롬프트를 이미지·빌드 컨텍스트·로그·릴리스에 포함하지 않는다. 게이트웨이는 기존 ChatGPT 로그인 확인 정책을 유지한다. API 키로 자동 전환하지 않는다.
3. 기존처럼 사용자 설정·메모리·서브에이전트를 끄고 임시 세션을 사용한다. 시도마다 새 스레드에서 한 턴만 실행한다. 읽기 전용 샌드박스와 도구 제한을 유지하고 개인 지침·스킬·MCP 설정이 유입되지 않는지 확인한다.
4. 별도 로그인과 재인증 절차를 확보한 뒤에는 인증 전용 영속 볼륨으로 전환할 수 있다. 임시 테스트의 볼륨 삭제 대상에서 운영 인증을 분리한다.

실제 운영 계정의 인증 저장 방식, 자동화 허용 범위, CLI 버전, 컨테이너 내 샌드박스 동작과 토큰 갱신은 아직 확인하지 않았다. 키링 기반이면 파일 마운트만으로 재사용할 수 없다.

## 통신 계약과 처리 흐름

아래 경로는 프로젝트가 제공할 내부 HTTP API다. 공식 App Server의 WebSocket 프로토콜과 별개다.

| 요청 | 동작 |
|---|---|
| `GET /healthz` | 게이트웨이 프로세스 응답 확인 |
| `GET /readyz` | 실행 파일, 로그인 상태, 작업 공간 사용 가능 여부 확인. 모델 요청이나 계정 상세 반환은 하지 않는다. |
| `POST /v1/renders` | `attemptId`, `remainingTimeoutMs`, `rawDocument`, 선택적 `renderPrompt`를 받아 세션 생성부터 회수까지 한 번 처리 |
| `DELETE /v1/renders/{attemptId}` | 해당 시도를 취소하고 회수한다. 이미 종료한 시도도 성공으로 처리한다. |

```mermaid
sequenceDiagram
    participant DB as PostgreSQL
    participant W as 워커
    participant G as 게이트웨이
    participant C as Codex CLI
    W->>DB: 작업 선점 및 시도 ID 기록
    W->>G: POST /v1/renders
    G->>G: 입력 검증, 시도 등록, 임시 공간 준비
    G->>C: 새 스레드에서 한 턴 실행
    par 임대 유지
        loop 실행 중 10초마다
            W->>DB: 30초 임대 갱신
        end
    and 결과 처리
        C-->>G: 완료 이벤트와 최종 HTML
        G->>G: 프로세스와 임시 공간 정리
        G-->>W: 결과 및 정리 상태
    end
    W->>W: HTML 허용 목록 검증
    W->>DB: 현재 시도와 유효한 임대를 확인해 게시
```

- [워커의 기존 계약](../packages/worker/src/agent.ts)에서 `open`은 로컬 세션을 준비하고 `runTurn`이 POST를 보낸다. 실제 원격 세션 생성 실패는 `stage: open`으로 보존하도록 내부 결과 타입과 관측 처리를 조정한다. 외부 오류 코드는 유지한다.
- 성공은 `html`, 실패는 `code`와 `stage`를 반환한다. 두 경우 모두 정리 실패를 별도 `cleanupError`로 전달할 수 있어야 한다. `close`는 정상 회수 확인 후 연결을 정리한다. 취소·미확인 종료·과거 시도 회수에는 DELETE를 사용한다.
- 문서 형식과 크기를 검증한다. 기존 원문 한도 1,048,576바이트와 JSON 인코딩·표현 요청을 포함한 전송 한도를 구분한다. 경로, 실행 인자, 환경 변수, 도구, 지침, 기존 스레드 ID는 입력으로 받지 않는다. 로그에는 식별자·소요 시간·정규화한 코드만 남긴다.
- 워커의 단조 시계 값은 전달하지 않는다. 기본 120초 중 남은 시간을 보내고 게이트웨이도 자체 상한을 적용한다. 정리에는 기존의 별도 3초 제한을 적용한다. 정리 지연이 성공 결과의 응답 시간을 잠식하지 않도록 응답과 회수 완료 시점의 경계를 구현 전에 확정한다.

### 장애와 재시도

| 상황 | 처리 원칙 |
|---|---|
| 중복 POST 또는 취소와 실행의 순서 역전 | 실행 전에 ID를 원자적으로 등록한다. 완료·취소한 ID는 요청이 뒤늦게 도착할 수 있는 기간 동안 보관하고 추가 턴을 거절한다. |
| 워커 종료, 임대 상실, 시간 초과 | 워커는 가능한 경우 DELETE를 보낸다. 게이트웨이도 응답 전 연결 유실과 독립 타이머로 해당 실행을 중단한다. |
| 게이트웨이 종료 또는 응답 유실 | 동일 POST를 자동 재전송하지 않는다. 일시 장애로 분류하고 워커만 새 시도 ID로 재시도한다. 재시작을 넘는 모델 호출의 정확히 한 번 실행은 보장하지 않는다. |
| 정리 실패 | [기존 큐](../packages/worker/src/queue.ts)가 공급자와 시도 ID로 10초 간격의 재회수를 담당한다. 이전 시도의 정리가 새 시도에 영향을 주지 않아야 한다. |
| 늦은 결과 또는 위험한 HTML | 워커가 기존 임대·시도 번호 조건과 HTML 검증을 유지한다. 만료된 결과는 게시하지 않으며 허용되지 않은 HTML은 재시도하지 않는다. |

기본 최대 시도 횟수는 3회다. 게이트웨이 장애가 지속되면 새 작업 선점을 일시 중지하고 준비 상태를 다시 확인한다. 작업 회수 루프는 계속 동작해야 한다.

## 단계별 구현 계획과 변경 파일

| 단계 | 대상 | 변경 사항 |
|---|---|---|
| 1. 실행 조건 확인 | [운영 문서](../ops/README.md), [워커 가이드](../packages/worker/README.md) | 전용 계정, 파일 로그인 갱신, CLI 버전·아키텍처, 인증 디렉터리 권한과 샌드박스 호환성을 확인한다. |
| 2. 실행 모듈 분리 | 신규 `apps/codex/`, `packages/worker/src/codex.ts`, `codex-exec.sh`, 관련 테스트 | 기존 어댑터와 고정 지침을 옮기고 HTTP 서버, 시도 관리, 준비 상태 검사와 회수를 추가한다. |
| 3. 워커 연결 | `packages/worker/src/{main,agent,service,index}.ts`, 신규 `gateway.ts`, `packages/worker/test/mock.ts` | 원격 공급자를 주입하고 취소와 정리 오류를 연결한다. 모의 워커의 로컬 Codex 회수 의존성을 제거한다. 필요하면 공통 스키마를 `packages/codex-protocol`로 분리한다. |
| 4. 이미지 분리 | 각 `package.json`, `pnpm-lock.yaml`, `.dockerignore`, `Dockerfile` | SDK 의존성을 옮긴다. 새 앱을 빌드 허용 목록에 추가한다. 공통 런타임이 전체 운영 의존성을 설치하므로 대상별 설치 범위를 조정한다. 네이티브 CLI와 CA 인증서는 Codex 이미지에 준비한다. |
| 5. Compose 구성 | `compose.yaml`, `compose.test.yaml`, `script/compose-test.sh`, `ops/{check.sh,compose-test.mjs}` | 전용 네트워크, 내부 URL과 준비 상태 검사를 추가한다. 모의 환경은 실제 로그인·게이트웨이 없이 실행할 수 있도록 의존성과 변수 보간을 점검한다. |
| 6. 릴리스 전환 | `script/compose-build.sh`, `ops/{publish,deploy,test}.sh`, `Jenkinsfile` | 기존 네 이미지에 Codex를 추가한다. 다이제스트 수, 헤더 포함 `images.env` 줄 수, 복구 검사와 배포 순서를 수정한다. Jenkins가 호출하는 스크립트와 보관 산출물을 함께 확인한다. |
| 7. 운영 계약 갱신 | `README.md`, `ops/README.md`, `docs/{rendering,agent-api}.md` | 인증 갱신, 기동·중단, 장애 복구 및 새 호출 경계를 실제 구현과 맞춘다. |

### 배포와 롤백

1. 이전 릴리스의 Compose, 이미지 다이제스트와 필요한 운영 변수는 복구 기간 동안 보존한다. [배포 스크립트](../ops/deploy.sh)의 기존 `CODEX_HOME` 문자열 검사는 새 서비스에도 일치하므로 이 검사만으로 실행 방식을 판별할 수 없다. 릴리스별 서비스 목록과 필수 변수를 구분한다.
2. 기존 워커의 신규 선점을 중지하고 진행 중인 작업과 미회수 시도를 비운다. 같은 `provider: codex`를 유지하므로 전환 전에 이전 PID 네임스페이스에서 정리를 끝내야 한다.
3. 네트워크 구성과 포트 미게시를 확인하고 새 Codex 서비스를 먼저 기동한다. [Compose의 준비 상태 의존성](https://docs.docker.com/compose/how-tos/startup-order/)을 정의하되 운영 경로는 `up --no-deps`를 사용하므로 배포 스크립트에서도 준비 완료를 명시적으로 기다린다.
4. 신규 워커를 시작하고 수용 기준을 확인한다. 실패하면 신규 워커의 선점을 중지하고 원격 실행을 정리한 다음 Codex 서비스를 중단한다. 기존 인증 디렉터리의 접근성과 CLI 호환성을 확인한 후 이전 워커를 복원한다. 이전 Compose에 없는 신규 서비스가 자동으로 사라진다고 가정하지 않는다.

## 구현 후 수용 기준

- 정상 문서에서 시도당 하나의 턴만 실행되며 안전한 HTML만 게시된다. 원문에 도구 실행이나 정책 변경 지시가 있어도 적용되지 않는다.
- 워커는 인증 디렉터리를 읽지 못하고 웹·인증·MCP·DB 컨테이너에서 게이트웨이에 직접 연결할 수 없다. 워커의 DB 접근과 Codex의 OpenAI 통신은 유지된다. Codex 서비스에는 DB 접속 정보와 호스트 작업 트리가 없다.
- 로그인 만료 시 준비 상태가 실패한다. 정상 재인증과 토큰 갱신 후 재기동해도 전용 로그인을 재사용한다.
- 워커 강제 종료, 응답 유실, 중복 요청, 취소 순서 역전, 게이트웨이 교체와 IP 변경 후 재연결 상황에서 이전 결과가 게시되거나 새 실행이 잘못 종료되지 않는다.
- 모의 인수 환경은 운영 자격 증명 없이 동작한다. 네 이미지 릴리스에서 다섯 이미지 릴리스로 전환하고 다시 복구할 수 있다.

위 항목은 향후 구현의 검증 계획이다. 이 문서 작성 단계에서는 컨테이너 실행, 로그인 확인, 모델 호출, 성능 측정을 수행하지 않았다.
