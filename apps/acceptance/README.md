# 서비스 인수 테스트

Linux, Node.js 24, pnpm, OpenSSL, Chromium과 테스트 전용 PostgreSQL을 사용한다. 기존 데이터를 삭제하지 않고 실행마다 새 인증 영역과 계정을 만든다. 워커가 해당 DB의 대기 작업을 처리하므로 운영 DB 및 다른 테스트의 DB와 분리한다.

저장소 루트에서 다음을 실행한다. `TEST_DATABASE_URL`에는 테스트 DB 접속 주소를 미리 지정한다.

```sh
pnpm install --frozen-lockfile
pnpm --filter @hunter/acceptance exec playwright install --with-deps chromium
DATABASE_URL="${TEST_DATABASE_URL:?}" pnpm migrate
pnpm --filter @hunter/web build
pnpm --filter @hunter/acceptance e2e
```

Playwright가 웹(13000)과 MCP(14001)를 시작한다. 웹이 OAuth 발급 요청도 처리한다. 테스트 전용 HTTPS 프록시는 127.0.0.1:14443과 localhost:14444에서 요청을 받아 각 서비스로 보낸다. 실행 시 생성한 인증서는 테스트 프로세스에서만 신뢰한다. MCP SDK의 동적 등록과 PKCE 승인, 원문 열람, 워커 시작 후 자동 게시, 금지 HTML 거절, 버전 복귀, 탐색과 접근 차단을 순서대로 확인한다. 워커는 실제 큐와 게시 정책을 사용하며 HTML 생성에만 모의 공급자를 쓴다. OpenAI 자격 증명은 필요 없다.

## 임시 Compose 환경

호스트의 18870 포트를 통합 앱 내부의 8870에 연결해 운영 서비스와 분리한다. 통합 앱의 `CONFIG_PATH`에 [fixtures.yaml](fixtures.yaml)을 마운트하고 같은 테스트 DB에 연결한다. 마이그레이션 후 HTTPS 프록시는 웹, 인증, MCP 요청을 모두 18870으로 전달한다. 테스트 DB는 127.0.0.1:15432에 게시한다. 호스트에서 `TEST_DATABASE_URL`과 함께 아래 환경 변수를 설정해 같은 e2e 명령을 실행한다.

- `E2E_EXTERNAL=1`이면 테스트가 통합 앱에 연결한다.
- `E2E_WORKER_START`는 저장소 루트에서 호출할 실행 파일의 절대 경로다. 테스트가 대기 중인 원문을 확인한 뒤 호출한다. 스크립트는 Compose에서 모의 워커 컨테이너를 시작한다.

테스트가 끝나면 호출자가 워커를 포함한 임시 환경을 정리한다.
