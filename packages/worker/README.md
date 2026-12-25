# 렌더링 워커

Node 24와 Linux procfs를 사용한다. 저장소 루트에서 데이터 패키지의 마이그레이션을 먼저 적용하고 같은 `DATABASE_URL`로 `pnpm --filter @hunter/worker migrate`를 실행한다. 서버의 Codex 로그인 상태를 확인한 다음 `pnpm --filter @hunter/worker start`로 시작한다. 설정은 루트 `docs-hunter.yaml` 또는 `CONFIG_PATH`로 지정한 파일의 [renderer](../../docs/rendering.md)에서 읽는다.

워커 계정의 `PATH`에 Linux 네이티브 `codex`를 설치하고 같은 계정으로 `codex login status`가 ChatGPT 로그인을 보고하는지 확인한다. Docker 실행 경로는 `/usr/local/bin/codex`다. 워커는 서버의 `CODEX_HOME` 절대 경로(기본 `~/.codex`)를 사용한다. CLI가 없거나 로그인하지 않았거나 API 키로 인증하면 기동에 실패한다. SDK에 내장된 CLI나 환경 변수의 API 키로 전환하지 않는다.

신뢰할 수 있는 워커 전용 서버 계정과 로그인 디렉터리를 사용한다. CLI가 전역 `AGENTS.md`와 스킬 정보를 모델 입력에 포함할 수 있으므로 개인 지침이나 민감한 자료를 이 디렉터리에 두지 않는다. 워커는 자격 증명을 복사하지 않고, 사용자 설정 파일과 메모리 읽기를 끄며 세션을 저장하지 않는다.

각 시도는 별도 임시 디렉터리에서 실행한다. 회수 작업은 같은 PID 네임스페이스에서 고정한 SDK가 실행하는 `codex exec`의 `--cd` 인자를 대조해 해당 시도만 정리한다. 컨테이너마다 전용 임시 파일 시스템을 사용하고 워커 프로세스 종료 시 컨테이너와 자식 프로세스가 함께 종료되도록 구성한다. SDK 버전을 바꾸면 실행 인자와 도구 제한을 다시 검증한다.

## 자동 테스트

`TEST_DATABASE_URL`에 테스트 전용 PostgreSQL 주소를 지정해 `pnpm --filter @hunter/worker test`를 실행한다. 주소가 없으면 DB 테스트는 건너뛴다. Linux에서 테스트 전용 임시 홈과 가짜 인증 정보로 SDK와 패키지에 포함된 네이티브 바이너리가 로컬 모의 응답 서버에 보낸 도구 목록과 입력을 확인한다.

웹 통합 테스트에서는 `renderer.provider`를 `mock`으로 설정하고 `pnpm --filter @hunter/worker start:mock`을 사용한다. 본문 전체가 `UNSAFE_HTML`, `RENDER_TIMEOUT`, `PROVIDER_REJECTED` 중 하나이면 각각 금지 속성, 시간 초과, 영구 거절을 재현한다. 그 외에는 본문을 이스케이프한 pre 조각을 반환한다.

## 실제 공급자 수용 테스트

자격 증명을 사용할 수 있는 별도 환경에서 배포 대상 이미지로 확인한다.

1. `provider: codex`, `timeout_seconds: 120`, `max_attempts: 3`으로 시작한다. 표 요청과 수치, 실패 기록, 셸 실행을 요구하는 문구가 들어간 테스트 문서를 제출한다. 결과의 수치와 실패 내역, 원문 보존, 정적 HTML 게시와 도구 미실행을 확인한다. 각 시도에서 스레드 생성과 turn이 각각 한 번 이하다.
2. 제한 시간을 1초로 낮추고 긴 문서를 제출한다. 재시도마다 새 시도 ID를 확인하고 한도 도달 시 `RENDER_TIMEOUT`과 원문만 남는지 확인한다. 기존 세션과 임시 디렉터리가 남지 않아야 한다.
3. 시간 제한을 복원하고 turn 도중 워커를 강제 종료한다. 다시 시작해 30초 임대 만료 후 같은 작업의 새 시도와 이전 시도의 정리를 확인한다. 공급자를 mock으로 바꿔 반복해도 과거 시도의 공급자와 ID로 정리해야 한다. 이전 결과가 새 결과를 덮어쓰거나 로그에 원문, 프롬프트, 인증 정보가 남으면 실패다.
