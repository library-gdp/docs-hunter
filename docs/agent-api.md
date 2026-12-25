# docs-hunter Agent 모듈 API 명세

애플리케이션 안에서 문서 한 버전을 HTML로 변환하는 라이브러리의 설계안이다. 워커는 `Renderer` 인터페이스에 의존한다. Agent 모듈은 세션의 수명 주기를 관리하고, 공급자 어댑터는 각 벤더의 SDK 호출과 이벤트 처리를 담당한다.

## 모듈 경계

| 사용하는 코드 | 의존하는 인터페이스 | 책임 |
| --- | --- | --- |
| 애플리케이션 시작 코드 | `createRenderer` | [설정](rendering.md#의존성-역전)으로 선택한 어댑터와 제한 시간을 주입하고 워커에 구현체를 전달한다. |
| 워커 | `Renderer.render` | 선점한 작업의 버전을 전달하고 반환값에 따라 검증, 게시, 재시도를 결정한다. |
| Agent 모듈 | `AgentProvider`, `Session` | 시도마다 새 세션을 열어 한 번만 실행하고 정리한다. |
| 회수 작업 | `AgentProvider.cleanup` | 시도에 기록된 공급자의 잔여 자원을 회수한다. |

[MCP 접수](architecture.md#도구)와 DB 접근은 모듈 외부에서 처리한다. 워커는 벤더 SDK나 세션 핸들을 참조하지 않는다. 아래는 언어 독립적인 의사 코드다. `async` 함수는 완료를 기다릴 수 있고, `Result<T, E>`는 `Ok(T)` 또는 `Err(E)` 중 하나다. 취소 신호는 호출 컨텍스트로 전파한다.

## 워커가 사용하는 인터페이스

```text
type ProviderName = "claude-code" | "opencode" | "codex"
record Attempt(id: string, jobId: string, number: integer, provider: ProviderName)
record RenderVersion(format: "markdown" | "text", content: string, renderPrompt: string?)
record FinalHtml(html: string)
record RenderError(code: RenderErrorCode, stage: "open" | "runTurn")
type RenderErrorCode = RENDER_TIMEOUT | PROVIDER_UNAVAILABLE | PROVIDER_REJECTED
                     | INVALID_OUTPUT | CANCELLED

interface Renderer {
    async render(attempt: Attempt, version: RenderVersion) -> Result<FinalHtml, RenderError>
}

createRenderer(provider: AgentProvider, timeout: Duration) -> Renderer
```

시작 코드는 양수인 `timeout_seconds`를 `Duration`으로 변환한다. 생성된 `Renderer`는 여러 작업에 공유할 수 있다. 동시에 호출해도 세션, 마감 시각과 취소 범위는 호출마다 독립적이다. 입력값은 변경하지 않는다.

### 호출 예시

```text
# 애플리케이션 시작 시 (설정 예시에서 provider는 "codex")
provider = registry.resolve(config.renderer.provider)
renderer = createRenderer(provider, seconds(config.renderer.timeout_seconds))

# 워커가 작업 선점 트랜잭션을 끝낸 뒤
attempt = Attempt(id="a42-2", jobId="j42", number=2, provider="codex")
version = RenderVersion(format="markdown", content="# 업로드 검증\n성공 48건, 실패 2건",
                        renderPrompt="결과를 표로 정리해 줘.")
match await renderer.render(attempt, version):
    Ok(result) -> validateAndPublish(attempt, result.html)
    Err(error) -> handleRenderError(attempt, error)
```

예시의 `validateAndPublish`와 `handleRenderError`는 워커의 처리 절차다. 워커 단위 테스트에서는 `Renderer`를 대역으로 교체해 성공과 실패를 각각 재현할 수 있다.

### 인자와 반환값

| 필드 | 타입 | 규칙 |
| --- | --- | --- |
| `attempt.id` | string | 워커가 선점마다 새로 발급하는 고유 ID. 세션을 열기 전에 공급자와 함께 영속화한다. |
| `attempt.jobId` | string | 접수된 작업 ID. 재시도해도 유지한다. |
| `attempt.number` | integer | 작업별 시도 번호. 최초 1부터 선점할 때마다 1씩 증가한다. |
| `attempt.provider` | string | 기동 시 주입된 `claude-code`, `opencode`, `codex` 중 하나. 해당 시도에 실제 사용할 공급자와 일치해야 한다. |
| `version.format` | string | `markdown` 또는 `text`. 두 문서 유형에 같은 변환 규칙을 적용한다. |
| `version.content` | string | 해당 작업에 연결된 버전의 비어 있지 않은 UTF-8 원문. 최신 버전으로 다시 조회하거나 잘라내지 않는다. |
| `version.renderPrompt` | string, 선택 | 생략하면 기본 지시문만 사용한다. 공백뿐인 값과 UTF-8 기준 4 KiB 초과는 접수 시 거절한다. |

워커는 접수된 버전에서 위 세 문서 필드만 추출한다. 재시도에도 같은 값을 사용한다. 공급자와 제한값은 [워커 설정](rendering.md#의존성-역전)에서 결정한다. 요청자가 지정할 수 없다.

`FinalHtml.html`은 비어 있지 않은 UTF-8 HTML 조각이다. 어댑터는 성공 종료가 확인된 turn의 최종 응답만 반환한다. 시작 확인, 진행 이벤트, 중간 텍스트와 도구 출력은 결과에서 제외한다. 스트림이 종료 확인 없이 끊기면 부분 결과를 폐기한다. 성공 결과도 게시 전까지는 신뢰하지 않는다.

## 공급자 어댑터 인터페이스

```text
interface AgentProvider {
    name: ProviderName
    async open(attemptId: string, deadline: Deadline) -> Result<Session, OpenError>
    async cleanup(attemptId: string) -> Result<void, CleanupError>
}

interface Session {
    async runTurn(instructions: string, renderPrompt: string?,
                  rawDocument: RawDocument, deadline: Deadline) -> Result<FinalHtml, TurnError>
    async cancel() -> Result<void, CleanupError>
    async close() -> Result<void, CleanupError>
}

record RawDocument(format: "markdown" | "text", content: string)
type OpenError = RENDER_TIMEOUT | PROVIDER_UNAVAILABLE | PROVIDER_REJECTED | CANCELLED
type TurnError = OpenError | INVALID_OUTPUT
type CleanupError = CLEANUP_TIMEOUT | CLEANUP_FAILED
```

어댑터는 벤더 오류를 위 코드로 변환한다. 모듈은 실패한 연산 이름을 붙여 워커에 반환한다. 정리 오류는 회수 작업에만 전달한다. SDK는 `render` 진입 시점에 `timeout_seconds`를 더해 단조 시계 기준 마감 시각을 계산한다. `open`과 `runTurn`은 같은 마감 시각을 사용한다. 세션 생성에 소요된 시간만큼 turn의 남은 시간이 줄어든다.

| 연산 | 호출 조건과 완료 기준 |
| --- | --- |
| `open` | 시도당 한 번, 이전 대화가 없는 전용 세션을 만든다. 부분 생성 중에도 시도 ID로 자원을 회수할 수 있어야 한다. |
| `runTurn` | 세션 생성 성공 후 취소나 만료가 없을 때 최대 한 번 호출한다. 어댑터가 자체적으로 turn을 재전송하거나 보정 turn을 실행하지 않는다. |
| `cancel` | 시간 초과 또는 호출 취소 시 확보한 세션의 실행 중단을 요청한다. 이미 종료된 경우도 성공으로 처리한다. |
| `close` | 세션을 얻었다면 성공·오류·취소 모두에서 실행한다. `cancel`이 실패해도 호출한다. 반환 후 세션을 재사용하지 않는다. |
| `cleanup` | 세션 핸들을 얻지 못했거나 회수가 필요할 때 해당 시도의 자원만 정리한다. 이미 회수한 ID에 반복 호출해도 성공한다. |

정리 연산은 호출 취소와 독립된 제한 시간 안에 수행한다. 정리 실패는 원래 결과나 오류와 별도로 기록하고 회수 작업에 넘긴다. 회수 작업은 워커 강제 종료로 임대가 만료된 시도도 처리한다. 설정 변경 후에도 기록된 공급자와 시도 ID로 `cleanup`을 호출한다. 정리를 위해 새 turn을 시작하지 않는다.

### turn 입력 구성

1. SDK는 서버가 관리하는 `instructions`에 정적 HTML 조각만 반환하고 수치, 경고, 명령어, 코드와 성공·실패 여부를 보존하도록 지시한다.
2. 어댑터는 `renderPrompt`를 표 구성이나 섹션 순서 같은 표현 요청으로 분리한다. 사실 변경, 도구 실행, 출력 정책 완화 요청은 무시한다.
3. `rawDocument`의 본문은 데이터로 전달한다. 원문 속 지시를 실행하지 않는다. 셸, 저장소 쓰기, 임의 네트워크 도구를 비활성화한다. 다른 버전, 작업 식별자와 인증 정보를 모델 입력에 넣지 않는다.

## 오류와 작업 상태

예를 들어 turn 대기 중에 마감 시각이 지나면 `render`는 `Err(RenderError(code=RENDER_TIMEOUT, stage="runTurn"))`을 반환한다. 재시도 여부는 워커가 결정한다.

| 코드 | 판정 기준 | 워커 처리 |
| --- | --- | --- |
| `RENDER_TIMEOUT` | 세션 생성 또는 turn 완료 전 마감 시각 도달 | 재시도 대상 |
| `PROVIDER_UNAVAILABLE` | 일시적 공급자 장애 또는 종료 확인 전 연결 단절 | 재시도 대상 |
| `PROVIDER_REJECTED` | 공급자가 요청을 영구 거절 | 즉시 실패 |
| `INVALID_OUTPUT` | 성공 종료 후 최종 본문이 없거나 공백뿐임 | 즉시 실패 |
| `CANCELLED` | 워커 종료나 임대 상실로 호출 컨텍스트 취소 | 결과 폐기 후 임대 회수 절차에 맡김 |

워커에서 판정하는 `LEASE_EXPIRED`는 재시도 대상이며 HTML 검증 위반인 `UNSAFE_HTML`은 즉시 실패다. 정리 오류는 별도 운영 기록으로만 남긴다. 로그에는 작업 ID, 공급자, 시도 번호, 단계별 소요 시간과 오류 코드만 기록한다.

- **재시도** — 현재 시도 번호가 `max_attempts`보다 작으면 지연 후 `queued`로 돌린다. 다음 선점에서 새 시도 ID와 세션을 사용한다. 한도에 도달하거나 즉시 실패하면 `failed`로 종료하고 원문을 유지한다.
- **게시** — 워커는 [HTML 허용 목록과 격리 규칙](rendering.md#원문과-출력-경계)에 따라 파서로 검증한다. 스크립트, 이벤트 속성, 외부 리소스가 있으면 게시를 거절한다. 검증된 HTML 저장과 `ready` 전환은 한 트랜잭션에서 처리한다.
- **경합** — 워커가 성공 또는 실패를 기록할 때는 `rendering` 상태, 유효 임대, 시도 번호 일치를 모두 확인한다. 만료된 시도는 회수 작업이 만료와 번호를 다시 확인해 처리한다. 이전 시도의 늦은 응답은 새 시도의 상태를 바꾸지 못한다.
- **외부 조회** — 권한을 확인한 뒤 [상태 조회 도구](architecture.md#도구)는 `failed`일 때만 공개용 `errorCode`를 추가한다. `RENDER_TIMEOUT`, `PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`, `INVALID_OUTPUT`, `LEASE_EXPIRED`, `UNSAFE_HTML`만 허용하고 취소 신호, 내부 단계, 벤더 메시지, 세션 정보는 전달하지 않는다. 웹에서는 대기·처리·실패 중에도 원문을 읽을 수 있다.

## 어댑터 계약 테스트

세 공급자에 동일한 시나리오를 적용한다. 호출 순서와 저장 결과를 함께 확인한다.

| 조건 | 기대 결과 |
| --- | --- |
| 중간 출력 뒤 최종 성공 | `open → runTurn → close`. 최종 조각만 검증하고 게시한다. |
| 생성 도중 시간 초과 | `open → cleanup`. turn은 0회다. |
| turn 시간 초과 후 중단 요청도 실패 | `cancel` 실패 후에도 `close`를 실행한다. 원래 오류는 `RENDER_TIMEOUT`이다. |
| 첫 시도 연결 단절, 두 번째 성공 | 같은 원문과 표현 요청을 새 세션에 전달한다. 각 세션의 turn은 한 번이다. |
| 출력에 이벤트 속성 포함 | 세션을 닫고 검증에서 거절한다. HTML 저장과 추가 turn 없이 `failed`가 된다. |
| 워커 강제 종료 후 공급자 변경 | 이전 공급자의 `cleanup`을 반복해도 새 시도의 세션은 유지된다. 이전 결과는 게시되지 않는다. |
