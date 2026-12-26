# 렌더링 워커와 에이전트 SDK

워커는 [Agent API 명세](agent-api.md)에 따라 docs-hunter SDK의 `render`를 호출한다. SDK가 세션 생성, 단일 turn 시작, 종료 이벤트 대기와 정리를 소유한다. 업로드한 에이전트에게 후속 turn을 요청하지 않는다.

## 의존성 역전

워커는 `Renderer`에 의존한다. SDK는 [공급자 포트](agent-api.md#공급자-어댑터-인터페이스)를 정의한다. 아래는 오류 타입을 생략한 호출 개요다.

```text
AgentProvider.open(attemptId, deadline) -> Session
Session.runTurn(instructions, renderPrompt, rawDocument, deadline) -> FinalHtml
Session.cancel()
Session.close()
AgentProvider.cleanup(attemptId)
```

초기 렌더링 에이전트는 Codex다. 워커 기동 시 설정 파일을 읽고 [Codex 어댑터](agent-api.md#codex-어댑터)를 내부 Renderer에 주입한다. 전용 HTTP 게이트웨이가 OpenAI의 공식 TypeScript 패키지 `@openai/codex-sdk`를 호출한다. Claude Code와 OpenCode는 향후 확장 후보로 둔다.

## 설정 파일

docs-hunter의 표준 설정 파일은 `docs-hunter.yaml`이다. 모든 애플리케이션 설정은 YAML로 작성한다.

```yaml
renderer:
  provider: codex
  timeout_seconds: 3600
  max_attempts: 3
```

설정 교체 후 워커 재시작 시 적용한다. 미등록 공급자, 누락된 게이트웨이 URL, 양수가 아닌 제한값은 기동 오류로 처리한다. [Codex 게이트웨이](codex-container.md)가 네이티브 CLI와 전용 계정의 ChatGPT 로그인을 확인한다. 워커는 준비 검사 실패 시 선점을 보류하고 회수 루프를 유지한다. 복구를 위해 각 시도에 실제 공급자와 시도 ID를 기록한다.

## 한 번의 시도

```text
async render(attempt, version):
    deadline = monotonicNow() + timeout
    match await provider.open(attempt.id, deadline):
        Err(code):
            await cleanupWithinLimit(provider, attempt.id)
            return Err(RenderError(code, "open"))
        Ok(session):
            try:
                raw = RawDocument(version.format, version.content)
                match await session.runTurn(template, version.renderPrompt, raw, deadline):
                    Ok(html): return Ok(html)
                    Err(code):
                        if code in [RENDER_TIMEOUT, CANCELLED]:
                            await cancelWithinLimit(session)
                        return Err(RenderError(code, "runTurn"))
            finally:
                await closeWithinLimit(session)
```

정리는 요청 취소와 별도의 제한 시간으로 실행한다. 종료된 turn의 세션을 재사용하지 않는다. 부분 생성이나 종료 실패도 회수할 수 있도록 어댑터는 시도 ID로 자원을 찾아 멱등하게 정리해야 한다. 정리 실패는 별도 기록하고 회수 작업이 재시도한다. 워커가 강제 종료되면 회수 작업이 임대 만료 시도를 찾아 당시 공급자의 cleanup을 실행한다.

## 작업 전이

1. 워커가 `queued` 행 하나를 원자적으로 `rendering`으로 바꾸고 시도 번호를 증가시킨다. 처리 중 임대를 갱신하며 DB 잠금을 잡은 채 에이전트를 기다리지 않는다.
2. SDK 반환 후 HTML 검증을 통과하면 동일 트랜잭션에서 버전에 결과를 기록하고 `ready`로 전환한다. 상태, 유효 임대와 시도 번호가 모두 일치할 때만 기록해 늦게 도착한 결과를 버린다.
3. 일시적 공급자 장애, 시간 초과, 임대 만료는 횟수 한도 내에서 지연 후 `queued`로 돌린다. 매번 새 세션을 사용한다. 한도 초과나 허용되지 않은 출력은 `failed`로 남기고 원문은 유지한다.
4. 일반 배포로 워커를 중지한 뒤 남은 `rendering` 작업은 임대 만료를 기다리지 않고 같은 작업 ID로 다시 대기시킨다. 임대 해제, `deploy_interruptions` 증가와 해당 시도의 정리 예약은 한 트랜잭션에서 처리한다. 시도 번호는 재사용하지 않는다. 일시적 오류와 임대 만료 모두 `attempt - deploy_interruptions`로 한도를 판단한다.
5. 로그에는 작업 ID, 공급자, 시도 번호, 단계별 소요 시간과 오류 코드만 남긴다. 대기 시간, 실패율, 회수 실패 건수를 공급자별로 관찰한다.

## 원문과 출력 경계

- 워커는 재시도에도 접수한 버전의 `renderPrompt`를 사용한다. 어댑터는 서버 지시문과 분리해 원문과 구분된 사용자 입력으로 전달한다. 생략 시 기본 템플릿을 따른다. 표 구성과 섹션 순서 등 표현 요청만 반영하며 사실 변경, 도구 실행이나 출력 정책 완화 요청은 무시한다. 프롬프트 유무와 무관하게 같은 HTML 검증을 거친다.
- 각 시도에는 해당 버전만 전달한다. 원문 속 명령은 데이터로 취급하고 셸, 저장소 쓰기, 임의 네트워크 도구를 비활성화한다.
- 지시문은 제목 계층, 요약, 절차, 표, 코드 블록을 활용하되 수치, 경고, 명령어와 실패 여부를 보존하도록 요구한다. 원문은 별도로 유지한다.
- 결과는 HTML 조각으로 받는다. 서버가 파서 기반 허용 목록으로 제목, 단락, 목록, 표, 코드 등 정적 요소만 허용한다. 스크립트, 이벤트 속성, 외부 리소스 등 정책 위반 시 게시를 거절한다.
- 웹은 서비스 소유 스타일을 적용하고 스크립트 권한 없는 sandbox iframe으로 격리한다. 원문은 텍스트로 출력한다. 생성 결과의 사실성은 자동 검증만으로 보장할 수 없으므로 출처와 원문을 함께 제공한다.
