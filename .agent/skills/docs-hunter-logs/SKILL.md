---
name: docs-hunter-logs
description: docs-hunter의 애플리케이션 JSON 로그를 설명하거나 Grafana Loki 및 Docker 로그에서 jobId로 문서 접수, 렌더링 지연, 재시도와 실패 원인을 추적할 때 사용한다.
---

# docs-hunter 작업 로그 읽기

업로드 응답 또는 배포 스모크의 `Submitted job`에서 서버가 발급한 `jobId`를 찾는다. 같은 작업은 재시도해도 이 값이 유지된다. 클라이언트의 `requestId`, 버전 ID, 시도 UUID로는 검색할 수 없다.

## 조회 범위

- Grafana 공용 로그 모니터링에서 환경과 `project=docs-hunter`를 고른다. 처음에는 서비스와 호스트를 All로 두고 본문에서 작업 UUID를 찾는다. `project`는 배포 프로젝트를 뜻한다. 사용자가 만든 문서 프로젝트명은 기록하지 않는다.
- loki-mcp에서는 먼저 `loki_labels`, `loki_label_values`로 환경, 프로젝트, 서비스 값을 확인한다. 접수 시각 전후 몇 분을 지정해 `loki_query_range`를 시간순으로 실행한다. 인덱스 라벨은 `environment`, `project`, `service_name`, `host` 네 개다. 아래 LogQL에서 환경과 UUID를 바꾼다.

```logql
{environment="prod",project="docs-hunter"} | json | jobId="550e8400-e29b-41d4-a716-446655440000"
```

```logql
{environment="prod",project="docs-hunter",service_name=~"worker|codex"} | json | event=~"render[.](retry|failed|cleanup_failed)"
```

- 작업 로그가 비면 `loki_query`에서 아래 식으로 앱, 워커, Codex의 최근 수집 여부를 비교한다. 각 서비스가 기동 시점부터 1분마다 내보내는 신호다. `loki_ready`가 성공해도 새 로그의 수집 여부는 별도로 확인해야 한다.

```logql
sum by (host, service_name) (count_over_time({environment="prod",project="docs-hunter"} |= "service.heartbeat" [5m]))
```

- 권한이 있으면 기존 `jobId`로 `get_render_status`를 조회한다. 앱의 `document.status`는 조회 시각의 DB 상태를 기록한다. 수집 복구 후에는 이 조회만으로 결과를 다시 기록할 수 있다. 과거 작업의 내부 사유는 없을 수 있다.
- 승인된 앱 호스트에서 직접 확인할 때는 배포에 사용한 Compose 환경에서 `docker compose -p docs-hunter logs --since=30m --timestamps app worker codex` 출력을 작업 UUID로 좁힌다. 운영 로그를 조회할 수 없으면 시간대와 비식별화한 관련 행만 요청한다. 수집용 비밀번호와 사용자 토큰은 조회에 필요 없다.

## 시도별로 읽기

`number`는 1부터 시작한다. 같은 작업의 행을 시도 번호로 묶고 서비스별 시각을 비교한다. 배포 중 중단한 시도도 번호를 소비하므로 시도 번호만으로 재시도 한도 소진을 판정하지 않는다.

| 서비스와 이벤트 | 해석 |
|---|---|
| app · `document.accepted` | 접수 응답을 얻었다. 작업별 문서는 `kind=workflow`다. 멱등 재요청에서도 같은 ID가 다시 보일 수 있다. |
| app · `document.status` | 조회 당시 `state`는 `queued`, `rendering`, `ready`, `failed` 중 하나다. 결과 집계에서 제외한다. |
| worker · `render.claimed` | 워커가 작업을 선점했다. `waitMs`는 최초 접수부터 이번 선점까지의 누적 시간이다. 재시도 간의 대기 시간만 나타내지는 않는다. |
| worker · `render.dispatched` | 게이트웨이가 HTTP 202로 배정을 확인했다. 다른 컨테이너의 `render.started`와 표시 순서가 바뀔 수 있다. |
| worker · `render.dispatch_unknown` | 응답 유실 등으로 접수 여부가 불명확하다. 이후 게시나 임대 만료를 확인한다. 이 행만 보고 재접수하지 않는다. |
| codex · `render.started` | 검증을 통과한 묶음의 실행을 시작한다. 한 세션은 최대 10건을 처리한다. |
| codex · `render.session_failed` | 세션에서 예외가 발생했다. 같은 묶음에서 먼저 게시한 문서도 있으므로 개별 결과를 대조한다. |
| `render.ready` / `render.failed` | 해당 시도의 게시 성공 또는 최종 실패다. 실패 시 `code`를 확인한다. |
| `render.retry` | 이번 시도를 끝내고 다시 대기시켰다. 다음 번호의 선점과 최종 결과를 찾는다. |
| `render.cleanup_failed` | 세션 정리 오류다. 이미 게시한 결과는 유지된다. |

Codex는 문서별로 즉시 게시하지만 게이트웨이가 세션 종료 시 결과를 모아 기록한다. `durationMs`는 묶음 전체의 경과 시간이다. 같은 묶음의 값을 합산하지 않는다. 모의 워커에서는 문서별 시간과 `render.timing`의 열기·실행·정리 시간이 보인다.

## 장애 판별

- `PROVIDER_UNAVAILABLE`이면 같은 시도의 `reason`을 확인한다. 공급자 예외는 알려진 패턴만 분류한다. 분류할 수 없는 예외는 `TURN_FAILED`로 남는다.

| 내부 사유 | 확인할 지점 |
|---|---|
| `DISPATCH_BUSY` | 배정 요청에 게이트웨이가 503을 반환했다. 세션 여유와 게이트웨이 상태를 확인한다. |
| `CODEX_SETUP`, `CODEX_LOGIN` | CLI 경로와 실행 환경, 서버 ChatGPT 로그인 검사 |
| `AUTH_REJECTED`, `RATE_LIMIT`, `NETWORK_ERROR` | 공급자 인증·권한, 사용량 제한, 연결 오류 징후 |
| `MCP_APPROVAL_REQUIRED` | CLI가 승인 요청을 할 수 없어 문서 도구 호출을 차단했다. 배포한 Codex 이미지의 [두 도구별 승인 설정](../../../apps/codex/agents/.codex/config.toml)을 확인한다. |
| `MCP_START_FAILED`, `READ_FAILED`, `PUBLISH_FAILED` | 문서 MCP 시작, 해당 인덱스의 읽기 또는 게시 도구 실패 |
| `DEADLINE`, `TURN_INCOMPLETE`, `NOT_PUBLISHED` | 실행 기한, SDK 종료 확인 누락, 정상 종료 후 게시되지 않은 문서 |

- 이전 이미지에서는 CLI 승인 거절도 마지막 실패 도구에 따라 `READ_FAILED` 또는 `PUBLISH_FAILED`로 기록됐다. 이 값만으로 파일 권한이나 DB 문제를 단정할 수 없다.
- `PROVIDER_UNAVAILABLE`은 배정 거절이나 종료 시 미처리 작업에서도 발생한다. `LEASE_EXPIRED`는 워커가 만료된 임대를 회수했다는 뜻이다. 두 경우 모두 `retry`와 `failed`를 구별한다. `UNSAFE_HTML`과 `INVALID_OUTPUT`은 게시 검증 또는 출력 문제다.
- 결과가 없으면 같은 시간대에 작업 ID 필터를 풀고 `render.session_failed`, `render.observation_failed`, `worker.step_failed`, `database.unavailable`을 확인한다. 관찰 실패나 수집 공백만으로 작업 실패를 단정하지 않는다. 권한이 있으면 `get_render_status`로 현재 상태를 대조한다.
- app의 `gateway.response`는 MCP의 HTTP 상태와 응답 시간이다. HTTP 200에도 도구 오류가 가능하다. `mcp.rejected`, `mcp.failed`, `gateway.failed`는 시간대로 대조하되 작업 ID가 없는 행을 특정 작업에 귀속하지 않는다.
- `mcp.exited`, `web.exited`, `gateway.exited`는 app에서 해당 자식 프로세스가 예기치 않게 종료됐다는 뜻이다. 기동 오류가 반복되면 `worker.start_failed`도 함께 확인한다.
- 분석 결과에는 관측한 시도, 오류 코드, 소요 시간과 확인되지 않은 부분을 구분한다. 원문, HTML, 프롬프트, 경로, 인증 정보, 원본 예외와 CLI 출력은 인용하지 않는다. 필드 정의는 [공통 로그 함수](../../../packages/data/src/log.ts)와 [렌더링 설계](../../../docs/rendering.md)를 참조한다.
