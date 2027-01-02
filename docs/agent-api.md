# docs-hunter Agent 모듈 API 명세

## 운영 워커와 Codex 게이트웨이

[공통 계약](../packages/renderer/src/index.ts)의 Dispatcher가 아래 HTTP API를 호출한다.

| 요청 | 동작 |
|---|---|
| GET /healthz | 프로세스 응답 검사 |
| GET /readyz | 로그인, CLI, 임시 공간, 볼륨과 DB 연결 검사 |
| GET /capacity | 동시 세션 슬롯이 있으면 200, 없으면 503 |
| POST /v1/renders | JSON 배정 목록을 등록한 직후 202 반환. 결과 스트림은 없다. |
| DELETE /v1/renders/{attemptId} | 해당 시도가 속한 세션을 취소하고 정리 결과 반환 |

POST 본문은 `documents` 배열, 양의 정수 `timeoutMs`(최대 3,600,000), `maxAttempts`로 구성한다. 배열에는 1~10개의 서로 다른 시도 UUID인 `id`와 상대 경로 `rawRef` 쌍을 넣는다. 원문, 모델 설정과 추가 필드는 거절한다. 형식 오류는 400, 중복 시도는 409, 여유 슬롯 부족은 503이다. 완료·취소 ID는 5분간 보관한다.

게이트웨이는 실행 전 DB에서 시도와 프로젝트, 참조를 검증하고 임대 잔여 시간으로 실행 기한을 제한한다. 한 스레드의 한 턴에서 다음 도구를 반복 호출한다.

- `read_document(index, offset?)`는 배정 순서의 0부터 시작하는 인덱스로 원문 일부와 형식, 표현 요청, 다음 위치를 반환한다.
- `finish_document(index, html?)`는 즉시 검증과 파일 게시, DB 전환을 수행한다. 모달, 줄별 해설과 다이어그램은 [문서 안의 상호작용](rendering.md#문서-안의-상호작용) 규격으로 작성한다. 렌더러가 검증 후 스타일과 필요한 다이어그램 뷰어를 같은 HTML에 넣는다. HTML 생략은 해당 문서의 실패다. 반환값의 `changed`는 작업 상태 갱신 여부다.

## 단일 문서 어댑터와 모의 테스트

아래 단일 문서 계약은 모의 워커와 SDK 단위 테스트에서 사용한다. 운영 배정과 복구에는 위의 비동기 계약을 적용한다.

## 모의 워커가 사용하는 인터페이스

| 시점 | 호출 | 결과 |
| --- | --- | --- |
| 애플리케이션 시작 시 | `createRenderer(provider, timeout)` | 워커가 공유할 렌더러(`Renderer`) |
| 워커가 작업을 선점할 때마다 | `renderer.render(attempt, version)` | 성공하면 HTML 조각, 실패하면 원인과 발생 단계 |

### 1. 렌더러 만들기

애플리케이션 시작 코드가 [워커 설정](rendering.md#설정-파일)을 읽어 두 인자를 준비한다. 아래는 Codex를 사용하고 한 번의 시도에 1시간을 허용하는 예시다.

```text
provider = registry.resolve("codex")
renderer = createRenderer(provider, seconds(3600))
```

| 인자 | 타입 | 설명 |
| --- | --- | --- |
| `provider` | `AgentProvider` | 설정에 지정한 이름으로 찾은 공급자 어댑터 객체다. 테스트에서는 로컬 SDK 또는 모의 어댑터를 사용한다. |
| `timeout` | `Duration` | 세션 생성부터 최종 응답까지 허용하는 시간이다. 양수인 `timeout_seconds`를 시간 값으로 변환한다. |

시작 코드는 반환된 `Renderer`를 워커에 전달한다. 여러 작업이 같은 렌더러를 동시에 사용해도 세션, 제한 시간과 취소 범위는 호출마다 독립적이다.

### 2. 문서 한 버전 렌더링하기

워커는 작업을 선점하고 DB 잠금을 해제한 뒤 `render`를 한 번 호출한다. 아래 예시는 작업 `j42`의 첫 시도가 시간 초과로 끝나 두 번째 시도에서 같은 검증 보고서를 다시 변환하는 상황이다.

```text
attempt = Attempt(
    id="a42-2",
    jobId="j42",
    number=2,
    provider="codex"
)
version = RenderVersion(
    format="markdown",
    content="# 업로드 검증\\n성공 48건, 실패 2건",
    renderPrompt="결과를 표로 정리해 줘."
)
result = await renderer.render(attempt, version)
```

`await`는 워커가 최종 결과를 기다린다는 뜻이다. 호출을 취소하면 호출 컨텍스트를 통해 Agent 모듈에 취소 신호가 전달된다. 모듈은 두 인자의 값을 변경하지 않는다.

#### 첫 번째 인자 · `attempt` (실행 정보)

`Attempt`의 네 필드는 모두 필수다. **재시도할 때 작업 ID는 유지하고 시도 ID는 새로 발급한다.** 예를 들어 같은 작업 `j42`의 첫 시도는 `a42-1`, 두 번째 시도는 `a42-2`다.

| 필드 | 타입 | 의미 |
| --- | --- | --- |
| `id` | 문자열 | 이번 시도의 고유 ID. 워커가 세션을 열기 전에 공급자 이름과 함께 저장한다. |
| `jobId` | 문자열 | 문서 접수 시 발급된 작업 ID |
| `number` | 정수 | 작업별 시도 번호. 1부터 시작해 선점할 때마다 1씩 증가한다. |
| `provider` | `ProviderName` | 렌더러에 연결된 공급자의 이름. 초기 등록값은 `codex`다. |

#### 두 번째 인자 · `version` (문서 내용)

워커는 작업에 연결된 버전에서 아래 필드만 읽어 `RenderVersion`을 만든다. 새 버전이 접수되더라도 재시도에는 처음 접수한 버전의 값을 그대로 사용한다.

| 필드 | 타입 | 필수 여부 | 의미 |
| --- | --- | --- | --- |
| `format` | 문자열 | 필수 | 원문 형식. `markdown` 또는 `text` |
| `content` | 문자열 | 필수 | 비어 있지 않은 UTF-8 원문 전체 |
| `renderPrompt` | 문자열 | 선택 | 표 구성 등 표현 요청. 생략하면 기본 지시문만 적용한다. 공백뿐이거나 UTF-8 기준 4 KiB를 넘으면 접수 시 거절한다. |

### 3. 결과 처리하기

`render`는 성공과 실패 중 한 가지 결과만 반환한다. 아래 표는 반환 타입 `Result<FinalHtml, RenderError>`를 읽는 방법이다.

| 결과 | 워커가 읽는 값 | 다음 행동 |
| --- | --- | --- |
| 성공 · `Ok(FinalHtml)` | `html`에 담긴 비어 있지 않은 UTF-8 HTML 조각 | HTML을 검증하고 게시 조건을 확인한다. |
| 실패 · `Err(RenderError)` | `code`는 [오류 원인](#오류와-작업-상태), `stage`는 발생 단계다. | 오류 코드와 남은 시도 횟수에 따라 재시도 여부를 결정한다. |

**성공 예시** — 위 검증 보고서를 변환하면 `html`에 다음과 같은 조각이 담긴다. 보고서에 기록된 실패 2건도 그대로 보존한다.

```html
<h1>업로드 검증</h1>
<table>
  <tr><th>성공</th><th>실패</th></tr>
  <tr><td>48건</td><td>2건</td></tr>
</table>
```

**실패 예시** — 세션을 연 뒤 최종 응답을 기다리다가 1시간 제한에 도달하면 `code`는 `RENDER_TIMEOUT`, `stage`는 `runTurn`이다. 세션을 만드는 동안 제한에 도달했다면 같은 오류 코드에 `stage`가 `open`으로 기록된다.

## 공급자 어댑터 인터페이스

Codex 어댑터는 아래 두 인터페이스를 구현한다. `AgentProvider`는 공급자별 세션을 관리하고, `Session`은 한 시도에서 에이전트와 한 번 주고받는 작업(turn)을 담당한다. 워커는 이 세션을 직접 제어하지 않는다.

### Codex 어댑터

[OpenAI Codex SDK의 TypeScript 사용법](https://github.com/openai/codex/blob/main/sdk/typescript/README.md)에 따라 내부 계약을 다음과 같이 구현한다.

- 단일 문서 SDK 테스트는 로컬 모의 응답 서버에 연결한다. 시도별 정리 대상에서 공유 로그인 디렉터리는 제외한다.
- `open`은 시도 ID에 실행 자원을 연결하고 `codex.startThread()`로 새 스레드를 만든다. 재시도에도 이전 스레드를 이어 쓰지 않는다.
- `runTurn`은 남은 시간과 호출 취소를 반영한 `AbortSignal`을 `thread.run(input, { signal })`에 전달한다. 성공한 호출의 `finalResponse`만 워커의 HTML 검증 단계로 넘긴다.
- `cancel`은 실행 중단을 요청한다. `close`와 `cleanup`은 어댑터가 구현할 정리 계약이다. 취소 신호를 보낸 뒤에도 실행 자원이 남는지 확인한다. 워커 강제 종료 후에는 별도 회수 작업이 시도 ID로 해당 자원만 정리할 수 있어야 한다.

### 세션 생성과 실행

`AgentProvider.name`은 공급자 이름(`ProviderName`)이다. 아래 메서드는 모두 비동기이며, 성공하면 표에 적힌 값을 반환하고 실패하면 공급자별 오류를 공통 코드로 변환해 반환한다.

| 메서드 | 성공 시 반환값 | 호출 규칙 |
| --- | --- | --- |
| `AgentProvider.open(attemptId, deadline)` | 새 `Session` | 시도 ID로 이전 대화가 없는 세션을 한 번 연다. 생성 도중에도 해당 ID로 자원을 회수할 수 있어야 한다. |
| `Session.runTurn(instructions, renderPrompt, rawDocument, deadline)` | `FinalHtml` | 세션 생성 후 취소나 만료가 없을 때 최대 한 번 호출한다. 어댑터에서 재전송하거나 추가 turn을 시작하지 않는다. |

`deadline`은 모듈이 `render`를 시작할 때 단조 시계로 계산한 마감 시각이다. 두 메서드가 같은 값을 사용한다. 예를 들어 제한 시간이 1시간이고 세션 생성에 15초가 걸렸다면 최종 응답까지 59분 45초가 남는다.

- `open`의 오류(`OpenError`)는 `RENDER_TIMEOUT`, `PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`, `CANCELLED` 중 하나다.
- `runTurn`의 오류(`TurnError`)는 위 네 코드에 `INVALID_OUTPUT`을 추가한다. 성공 종료가 확인된 최종 응답만 사용하며, 연결이 끊기면 중간 출력을 폐기한다.

### 세션 정리

| 메서드 | 호출 조건과 완료 기준 |
| --- | --- |
| `Session.cancel()` | 시간 초과 또는 호출 취소 시 확보한 세션의 실행 중단을 요청한다. 이미 종료된 경우도 성공으로 처리한다. |
| `Session.close()` | 세션을 얻었다면 성공·오류·취소 모두에서 실행한다. `cancel`이 실패해도 호출한다. 반환 후 세션을 재사용하지 않는다. |
| `AgentProvider.cleanup(attemptId)` | 세션을 얻지 못했거나 회수가 필요할 때 해당 시도의 자원만 정리한다. 이미 회수한 ID에 반복 호출해도 성공한다. |

세 메서드는 성공 시 별도 값이 없고, 실패 시 `CleanupError`로 `CLEANUP_TIMEOUT` 또는 `CLEANUP_FAILED`를 반환한다.

정리 연산은 호출 취소와 독립된 제한 시간 안에 수행한다. 정리 실패는 원래 결과나 오류와 별도로 기록하고 회수 작업에 넘긴다. 회수 작업은 워커 강제 종료로 임대가 만료된 시도도 처리한다. 설정 변경 후에도 기록된 공급자와 시도 ID로 `cleanup`을 호출한다. 정리를 위해 새 turn을 시작하지 않는다.

### turn 입력 구성

1. SDK는 서버가 관리하는 `instructions`에 정적 HTML 조각만 반환하고 수치, 경고, 명령어, 코드와 성공·실패 여부를 보존하도록 지시한다.
2. 어댑터는 `renderPrompt`를 표 구성이나 섹션 순서 같은 표현 요청으로 분리한다. 사실 변경, 도구 실행, 출력 정책 완화 요청은 무시한다.
3. `rawDocument`는 `version.format`과 `version.content`를 담은 `RawDocument`다. 본문은 데이터로 전달한다. 원문 속 지시를 실행하지 않는다. 셸, 저장소 쓰기, 임의 네트워크 도구를 비활성화한다. 다른 버전, 작업 식별자와 인증 정보를 모델 입력에 넣지 않는다.

## 오류와 작업 상태

워커는 `RenderError.code`에 담긴 다음 다섯 가지 값(`RenderErrorCode`)으로 후속 처리를 결정한다.

| 코드 | 판정 기준 | 워커 처리 |
| --- | --- | --- |
| `RENDER_TIMEOUT` | 세션 생성 또는 turn 완료 전 마감 시각 도달 | 재시도 대상 |
| `PROVIDER_UNAVAILABLE` | 일시적 공급자 장애 또는 종료 확인 전 연결 단절 | 재시도 대상 |
| `PROVIDER_REJECTED` | 공급자가 요청을 영구 거절 | 즉시 실패 |
| `INVALID_OUTPUT` | 성공 종료 후 최종 본문이 없거나 공백뿐임 | 즉시 실패 |
| `CANCELLED` | 워커 종료나 임대 상실로 호출 컨텍스트 취소 | 결과 폐기 후 임대 회수 절차에 맡김 |

워커에서 판정하는 `LEASE_EXPIRED`는 재시도 대상이며 HTML 검증 위반인 `UNSAFE_HTML`은 즉시 실패다. 정리 오류는 별도 운영 기록으로만 남긴다. [렌더링 로그](rendering.md#작업-로그)의 내부 사유 `reason`은 진단에만 사용한다. 재시도 여부는 기존 오류 코드와 시도 한도로 판단한다.

- **재시도** — 배포 중단 횟수를 뺀 `attempt - deploy_interruptions`가 `max_attempts`보다 작으면 `queued`로 돌리고 2초 뒤부터 다시 배정한다. 다음 선점에서 새 시도 ID와 세션을 사용한다. 한도에 도달하거나 즉시 실패하면 `failed`로 종료하고 원문을 유지한다.
- **게시** — 게시 모듈은 [HTML 허용 목록과 격리 규칙](rendering.md#원문과-출력-경계)에 따라 파서로 검증한다. 공급자가 반환한 스크립트, SVG, 이벤트 속성, 외부 리소스와 잘못된 다이어그램은 게시를 거절한다. [시도별 HTML 파일을 저장한 뒤](data-architecture.md#게시와-조회) 임대가 여전히 유효할 때만 `ready` 전환을 커밋한다.
- **경합** — 게시 모듈은 성공 또는 실패를 기록할 때 `rendering` 상태, 유효 임대, 시도 번호 일치를 모두 확인한다. 만료된 시도는 회수 작업이 만료와 번호를 다시 확인해 처리한다. 이전 시도의 늦은 응답은 새 시도의 상태를 바꾸지 못한다.
- **외부 조회** — [상태 조회 도구](mcp.md#get_render_status)는 권한을 확인한 뒤 `failed`일 때만 공개용 `errorCode`를 추가한다. `RENDER_TIMEOUT`, `PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`, `INVALID_OUTPUT`, `LEASE_EXPIRED`, `UNSAFE_HTML`만 허용하고 취소 신호, 내부 단계, 벤더 메시지, 세션 정보는 전달하지 않는다. 웹에서는 대기·처리·실패 중에도 원문을 읽을 수 있다.

## 어댑터 계약 테스트

초기에는 Codex에 아래 시나리오를 적용한다. 공급자 교체는 테스트용 어댑터를 함께 등록해 검증한다. 호출 순서와 저장 결과를 함께 확인한다.

| 조건 | 기대 결과 |
| --- | --- |
| 중간 출력 뒤 최종 성공 | `open → runTurn → close`. 최종 조각만 검증하고 게시한다. |
| 생성 도중 시간 초과 | `open → cleanup`. turn은 0회다. |
| turn 시간 초과 후 중단 요청도 실패 | `cancel` 실패 후에도 `close`를 실행한다. 원래 오류는 `RENDER_TIMEOUT`이다. |
| 첫 시도 연결 단절, 두 번째 성공 | 같은 원문과 표현 요청을 새 세션에 전달한다. 각 세션의 turn은 한 번이다. |
| 출력에 이벤트 속성 포함 | 세션을 닫고 검증에서 거절한다. HTML 저장과 추가 turn 없이 `failed`가 된다. |
| 워커 강제 종료 후 공급자 변경 | 이전 공급자의 `cleanup`을 반복해도 새 시도의 세션은 유지된다. 이전 결과는 게시되지 않는다. |
