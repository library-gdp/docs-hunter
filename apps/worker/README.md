# 렌더링 워커

Node 24와 Linux procfs를 사용한다. 저장소 루트에서 데이터 패키지의 마이그레이션을 먼저 적용하고 같은 `DATABASE_URL`과 공유 볼륨의 절대 경로 `DOCUMENT_ROOT`로 `pnpm --filter @hunter/worker migrate`를 실행한다. `CODEX_GATEWAY_URL=http://codex:8080`으로 내부 게이트웨이를 지정한 뒤 `pnpm --filter @hunter/worker start`로 시작한다. 설정은 루트 `docs-hunter.yaml` 또는 `CONFIG_PATH`에서 읽는다.

[Codex 컨테이너](../../docs/codex-container.md)가 전용 로그인과 CLI, 시도별 임시 디렉터리를 관리한다. 워커는 준비 검사 실패 시 선점을 보류하고 만료 임대와 미회수 시도 처리를 계속한다. 연결이 끊기면 같은 요청을 다시 보내지 않는다. 원격 회수 실패는 DB에 기록하고 시도 ID로 다시 요청한다.

## 자동 테스트

`TEST_DATABASE_URL`에 테스트 전용 PostgreSQL 주소를 지정해 `pnpm --filter @hunter/worker test`를 실행한다. 주소가 없으면 DB 테스트는 건너뛴다. `pnpm --filter @hunter/codex test`는 Linux에서 테스트 전용 임시 홈과 가짜 인증 정보로 SDK와 패키지에 포함된 네이티브 바이너리가 로컬 모의 응답 서버에 보낸 도구 목록과 입력을 확인한다.

웹 통합 테스트에서는 `renderer.provider`를 `mock`으로 설정하고 `pnpm --filter @hunter/worker start:mock`을 사용한다. 본문 전체가 `UNSAFE_HTML`, `RENDER_TIMEOUT`, `PROVIDER_REJECTED` 중 하나이면 각각 금지 속성, 시간 초과, 영구 거절을 재현한다. `INTERACTIVE_HTML`은 긴 문서에서 모달, 줄별 해설, 팝오버와 탭을 재현한다. `DIAGRAM_HTML`은 본문과 접힌 영역에 각각 [다이어그램](../../docs/rendering.md#다이어그램-확대와-이동)을 게시한다. 그 외에는 본문을 이스케이프한 pre 조각을 반환한다.

## 실제 공급자 수용 테스트

자격 증명을 사용할 수 있는 별도 환경에서 배포 대상 이미지로 확인한다.

1. `provider: codex`, `timeout_seconds: 3600`, `max_attempts: 3`으로 시작한다. 표 요청과 수치, 실패 기록, 셸 실행을 요구하는 문구가 들어간 테스트 문서를 제출한다. 결과의 수치와 실패 내역, 원문 보존, 모델이 작성한 스크립트 차단과 지정한 문서 MCP 외의 도구 미실행을 확인한다. 각 시도에서 스레드 생성과 turn이 각각 한 번 이하다.
2. 제한 시간을 1초로 낮추고 긴 문서를 제출한다. 재시도마다 새 시도 ID를 확인하고 한도 도달 시 임대 만료 오류과 원문만 남는지 확인한다. 기존 세션과 임시 디렉터리가 남지 않아야 한다.
3. 시간 제한을 복원하고 turn 도중 워커를 강제 종료한다. 세션이 계속 게시하는지 확인한다. Codex까지 강제 종료한 경우에는 1시간 임대 만료 후 미완료 작업만 다시 배정해야 한다. 모의 환경은 별도 테스트 DB에서만 실행한다. 이전 결과가 새 결과를 덮어쓰거나 로그에 원문, 프롬프트, 인증 정보가 남으면 실패다.
