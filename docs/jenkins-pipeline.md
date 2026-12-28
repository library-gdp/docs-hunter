# GitHub Actions CI와 Jenkins CD 실행 흐름

[GitHub Actions CI](../.github/workflows/ci.yml)는 `main`에서 `workflow_dispatch`로만 실행한다. 일반 버전의 CI가 성공하면 GitHub 저장소의 [`workflow_run` 웹훅](https://docs.github.com/en/webhooks/webhook-events-and-payloads#workflow_run)으로 [Jenkins CD](../Jenkinsfile)를 시작한다. Actions에 Jenkins 접속 정보나 API 토큰을 전달하지 않는다. 설정값과 실행 순서는 [운영 가이드](../deploy/README.md#github-웹훅으로-자동-배포)를 따른다.

## GitHub Actions CI

하나의 GitHub 호스팅 Ubuntu 24.04 러너에서 작업 공간과 Docker 데몬을 공유한다. 버전 커밋을 위해 `contents: write`를 부여한다. 체크아웃 후 Git 인증 정보는 남기지 않고 푸시 단계에서만 Git 자격 증명 도우미에 토큰을 전달한다. 이미지 이름은 `docs-hunter-ci-app`, `docs-hunter-ci-codex`다. 필수 입력 `version`을 `IMAGE_TAG`로 사용한다. 실행을 구별하기 위해 `IMAGE_REVISION`에 커밋 SHA를, `IMAGE_BUILD`에 `<run_id>-<run_attempt>`를 기록한다.

### Prepare와 Verify

동시 실행 잠금을 얻은 후 최신 `main`과 전체 이력을 체크아웃한다. [prepare-version.sh](../deploy/prepare-version.sh)가 [버전 형식](../deploy/README.md#버전-입력과-재시도)을 검사하고 루트 `package.json`의 첫 번째 부모를 따라 버전 이력을 확인한다. 일반 버전은 이미 사용한 값이면 중단한다. [version.mjs](../deploy/version.mjs)로 루트와 각 워크스페이스의 `package.json`을 갱신하고 변경된 파일만 러너에서 커밋한다. 이때의 HEAD를 `IMAGE_REVISION`으로 사용한다.

의존성을 설치하기 전에 [publish.sh](../deploy/publish.sh)의 `--check` 모드에서 Docker Buildx로 앱과 Codex의 버전 태그를 조회한다. 두 태그가 모두 없다고 확인한 경우에만 진행한다. 조회 오류가 나면 중단한다. 대문자 `-SNAPSHOT`으로 끝나는 버전은 Git과 레지스트리의 중복 검사를 생략한다. 같은 스냅샷을 다시 빌드할 때 버전 변경이 없으면 기존 커밋을 사용한다.

1. [package.json](../package.json)의 Node와 pnpm 버전을 사용한다. Corepack으로 pnpm을 활성화하고 `pnpm install --frozen-lockfile`로 의존성을 설치한다. 인수 테스트에 고정된 Playwright 버전에 맞춰 Chromium과 시스템 의존성을 설치한다.
2. [deploy/test.sh](../deploy/test.sh)가 이미지 게시, 웹훅과 `latest` 이미지 대조, 중복 배포 방지, 배포 복구와 스모크 동작을 검사한다. 외부 서비스와 운영 호스트는 모의 처리한다.
3. [deploy/check.sh](../deploy/check.sh)가 [Compose 설정 검사](../deploy/compose-test.mjs)와 타입 검사를 실행한다. 임시 PostgreSQL 17 컨테이너의 접속 주소를 `TEST_DATABASE_URL`로 전달해 `pnpm test`를 실행하고 종료 시 DB 컨테이너를 정리한다.

### Images

[deploy/compose-build.sh](../deploy/compose-build.sh)가 저장소 루트를 빌드 컨텍스트로 사용한다. [deploy/Dockerfile](../deploy/Dockerfile)에서 웹, 인증, MCP, 워커를 하나의 앱 이미지로 빌드한다. `docs-hunter-ci-codex` 이미지는 SDK와 네이티브 CLI를 포함한다. 두 이미지에 다음 라벨을 기록한다.

| 라벨 | 값 |
| --- | --- |
| `org.opencontainers.image.version` | `IMAGE_TAG` |
| `org.opencontainers.image.revision` | `IMAGE_REVISION` |
| `io.github.library-gdp.docs-hunter.build` | `IMAGE_BUILD` |

CI에서는 두 이미지에 포함된 `package.json`의 버전이 입력값과 일치하는지 확인한다.
[이미지 검사](../deploy/check-images.sh)는 네트워크를 끄고 Codex 이미지의 작업 디렉터리를 `apps/codex/agents/` 전체와 재귀 비교한다. 앱의 하네스·SDK 제외 여부, 비루트 CLI 실행과 로그인 없는 게이트웨이의 상태 응답도 검사한다.

### Mock acceptance

[deploy/compose-test.sh](../deploy/compose-test.sh)는 `SKIP_BUILD=1`로 Images 단계의 결과를 그대로 사용한다.

1. 빌드마다 임의의 Compose 프로젝트 이름과 DB 암호를 만든다. [기본 Compose 설정](../deploy/compose.yaml)에 [테스트 설정](../deploy/compose.test.yaml)을 적용하고 [테스트용 YAML](../apps/acceptance/fixtures.yaml)을 마운트한다.
2. 테스트 설정에만 정의된 임시 PostgreSQL을 시작해 마이그레이션을 실행하고 호스트의 18870 포트에서 웹, 인증, MCP가 준비될 때까지 기다린다.
3. [Playwright 인수 테스트](../apps/acceptance/README.md)가 문서를 접수하고 처리 대기 중인 원문을 확인한다. 이 시점에 `E2E_WORKER_START`로 같은 스크립트를 다시 호출해 모의 공급자를 쓰는 worker를 시작한다. 워커가 처리하기 전과 후의 문서 상태를 순서대로 검사할 수 있다.
4. 스크립트 종료 시 `docker compose down -v --remove-orphans`로 테스트 컨테이너와 네트워크, 볼륨을 정리한다.

### Publish와 산출물 보관

인수 테스트까지 통과하면 GitHub Actions가 빌드한 커밋을 `main`에 푸시한다. 그사이 원격 `main`에 다른 커밋이 추가돼 푸시가 거절되면 이미지 게시 전에 중단한다. 새 커밋을 푸시한 뒤 게시에 실패하면 해당 일반 버전은 이미 사용한 것으로 처리한다.

`docker-hub` 환경의 게시용 Secrets는 태그 조회와 게시 단계에만 전달한다. [deploy/publish.sh](../deploy/publish.sh)는 실행마다 임시 Docker 설정 디렉터리로 로그인하고 종료 시 로그인 정보를 삭제한다. 일반 버전은 두 태그의 중복 여부를 다시 확인한 뒤 게시한다.

두 이미지의 버전 태그를 게시하고 SHA-256 다이제스트를 모두 확인한 뒤 일반 버전일 때만 같은 이미지로 각 저장소의 `latest`를 갱신한다. CI 실행이 서로의 태그를 덮어쓰지 않도록 한 번에 한 실행만 진행한다. 두 저장소 갱신은 별도 요청이므로 중간에 실패하면 한쪽만 바뀔 수 있다. Jenkins는 버전, 커밋, CI 실행과 시도 번호 중 하나라도 다르면 배포를 중단한다.

일반 버전은 두 `latest` 갱신까지, 스냅샷은 두 버전 태그 게시까지 성공하면 다음 파일을 `release-<version>-<run_attempt>` 산출물로 업로드한다. 이 파일은 게시 이력과 수동 복구용으로 보관한다.

- `images.env`의 첫 줄은 `# <IMAGE_TAG>`이고, `APP_IMAGE`와 `CODEX_IMAGE`는 `저장소@sha256:다이제스트` 형식이다.
- [compose.yaml](../deploy/compose.yaml)은 같은 커밋에서 이 두 변수를 참조하는 서비스 구성이다.

산출물 업로드까지 성공해야 자동 배포를 시작한다. 두 태그가 갱신된 뒤 업로드만 실패하면 수동 배포할 수 있다. Jenkins는 GitHub Actions 산출물을 내려받지 않는다. 러너의 로컬 이미지와 작업 공간은 작업 종료 시 폐기된다.

## Jenkins CD

일반 Pipeline은 **Pipeline script from SCM**과 Branch Specifier `*/main`으로 설정한다. `docker-host` 노드에서 체크아웃하고 같은 작업 공간의 `node:24.20.0-bookworm` 컨테이너에서 배포한다. [production-config.mjs](../deploy/production-config.mjs)가 사용하는 YAML 라이브러리를 위해 `@hunter/auth`의 운영 의존성만 잠금 파일 기준으로 설치한다. 설치 스크립트는 실행하지 않는다.

### 웹훅 수신

[Generic Webhook Trigger](https://plugins.jenkins.io/generic-webhook-trigger/)가 GitHub의 서명을 검증하고 [Jenkinsfile](../Jenkinsfile)의 필터를 적용한다. `library-gdp/docs-hunter`의 `.github/workflows/ci.yml`을 `main`에서 `workflow_dispatch`로 실행한 경우만 대상이다. 이벤트가 `workflow_run`, 동작이 `completed`, 결론이 `success`여야 한다. `workflow_run.display_title`은 CI의 `run-name`인 `CI <버전>`을 사용한다. 대문자 `-SNAPSHOT`으로 끝나면 배포 작업을 만들지 않는다.

웹훅으로 시작한 빌드는 `GenericCause`로 구분하고 최초 설치, 문서 이관, 운영 스모크를 허용하지 않는다. `workflow_run.head_sha`는 CI가 버전 커밋을 만들기 전의 SHA일 수 있다. 따라서 버전은 실행 제목에서, 빌드 번호는 `workflow_run.id`와 `workflow_run.run_attempt`에서, 커밋은 Jenkins가 가져온 `origin/main`에서 얻는다. 이 값을 이미지 라벨과 대조하므로 늦게 도착한 알림이 다른 빌드를 배포할 수 없다.

### Deploy Production

CD 컨테이너는 Docker 소켓 없이 기본 브리지 네트워크에서 실행한다. Folder Properties의 `PROD_HOST`와 `PROD_PORT`로 SSH 연결한다. 같은 노드의 호스트 OS에 접속하려면 `PROD_HOST=host.docker.internal`과 실제 SSH 포트를 지정한다. Jenkinsfile이 이 별칭을 Docker의 host-gateway에 연결한다. 배포용 Docker Compose 명령은 호스트의 운영 계정으로 실행한다.

[production.sh](../deploy/production.sh)는 체크아웃한 HEAD와 빌드 시 가져온 `origin/main`이 같은지 검사한다. 이 단계에서만 SSH 키와 검증된 호스트 키 파일을 사용한다.

이 단계에서만 `docs-hunter-prod-postgres`의 사용자명과 비밀번호를 읽는다. [database-url.mjs](../deploy/database-url.mjs)가 계정 정보와 `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`로 접속 문자열을 만든다. [production-config.mjs](../deploy/production-config.mjs)가 Folder Properties를 검증하고 기본 YAML의 `auth.web`에 `WEB_URL`을 반영한다. OAuth 발급자는 같은 주소를 사용하고 MCP와 스모크 검사 주소는 여기에 `/mcp`를 붙여 만든다. SSH 표준 입력으로 복구 모드, 스모크 실행 여부, 접속 문자열, 인증 정보, 레지스트리를 포함한 저장소 접두사, 커밋 SHA와 자동 배포에서 검증할 `버전:커밋:빌드 번호`(수동 실행은 빈 줄)를 한 줄씩 전송한 뒤 배포 파일을 전송한다. `BOOTSTRAP=true`이면 `docs-hunter-prod-bootstrap`에서 읽은 사용자 이름과 비밀번호, 초기 프로젝트 이름을 JSON 한 줄로 전송한다. 이 값은 앱 컨테이너의 초기화 명령에 표준 입력으로 전달한다. 일반 배포에서는 `SMOKE_TEST=true`일 때만 `docs-hunter-prod-smoke-token`을 읽어 네 번째 줄로 보낸다. 기본값은 `false`이며 이때는 빈 줄을 보낸다. 토큰은 호스트에서 스모크 프로세스 환경에만 설정한다. 마이그레이션과 서비스 교체, 이전 릴리스 복구에 동일한 `DATABASE_URL`을 사용한다. 접속 문자열은 Jenkins 산출물과 릴리스 파일에 저장하지 않는다.

운영 호스트의 임시 디렉터리에 배포 스크립트, Compose 및 생성한 설정을 전송한다. 운영 스모크를 실행할 때만 주소와 프로젝트를 `smoke.env`에 기록하고 임시 디렉터리와 함께 정리한다. `production.env`와 `docs-hunter.yaml`은 릴리스별로 보관해 복구 시 이전 값을 사용한다. 최초 설치는 `BOOTSTRAP`을 선택한 경우에만 허용한다.

[deploy.sh](../deploy/deploy.sh)가 배포 잠금을 획득한 뒤 [pull-latest.sh](../deploy/pull-latest.sh)가 운영 계정으로 `<저장소>-app:latest`와 `<저장소>-codex:latest`를 매번 pull한다. 각 pull 결과의 SHA-256 다이제스트로 이미지를 조회하고 두 이미지의 버전과 빌드 번호가 일치하고 각각의 커밋이 체크아웃한 `main`과 같은지 확인한다. 검증에 성공하면 해당 릴리스의 `images.env`에 두 다이제스트를 고정한다. 이후 `latest`가 바뀌어도 마이그레이션과 기동에는 내려받은 이미지를, 복구에는 이전 릴리스의 이미지를 사용한다.

자동 배포에서는 잠금을 보유한 상태에서 두 이미지의 라벨을 웹훅과 대조한다. 검증한 결과가 `current/images.env`와 같으면 릴리스 디렉터리 생성, 마이그레이션과 서비스 교체를 생략하고 성공한다. 수동으로 실행하면 같은 이미지에도 설정 변경을 반영할 수 있다.

### 문서 볼륨 전환과 일반 배포

`MIGRATE_DOCUMENT_VOLUME`은 기본값이 `false`인 일회성 전환 옵션이다. `BOOTSTRAP`과 동시에 선택할 수 없다. 기존 외부 DB 기반 릴리스에 `DOCUMENT_ROOT`가 없을 때만 [문서 볼륨 전환](../deploy/README.md#문서-볼륨으로-첫-전환)을 허용한다. 일반 배포에서 이 릴리스는 계속 차단한다.

전환 시 운영자가 쓰기를 차단한다. Jenkins는 SSH로 `volume` 모드를 전달한다. [volume.sh](../deploy/volume.sh)가 이전 앱의 DB 주소, 대기열과 볼륨 여유 공간을 확인하고 서비스를 중지한다. 작업 상태와 여유 공간을 다시 확인하고 이관 전 문서의 SHA-256을 계산한 뒤 마이그레이션을 시작한다. 이후 모든 버전의 파일을 다시 읽어 비교하고 서비스 기동과 선택적 스모크를 거쳐 `current`를 갱신한다. 서비스 중지부터 마이그레이션 호출 직전까지 실패하면 이전 릴리스 기동을 시도한다. 호출 이후에는 구버전이 동작하지 않을 수 있으므로 서비스를 중지하고 운영자 복구를 요청한다.

일반 배포와 최초 설치에서는 기존 PostgreSQL에 마이그레이션을 실행하고 서비스를 갱신한다. 최초 설치는 Compose 준비 확인 후 [첫 계정과 프로젝트 권한 설정](../apps/mcp/src/bootstrap.ts)에 성공해야 `current`를 갱신한다. `SMOKE_PROJECT`는 사용하지 않는다. 일반 배포는 [운영 절차](../deploy/README.md)에 따라 기존 워커 종료 후 중단된 렌더링을 다시 대기열에 넣는다. 서비스 준비 확인 후 `current`를 갱신한다. `SMOKE_TEST`를 선택하면 운영 스모크까지 성공해야 `current`를 갱신한다. 원격 명령이 실패하면 빌드도 실패한다. 이미 게시한 이미지와 보관한 파일은 유지된다.

## 실패와 종료 처리

`disableConcurrentBuilds()`는 같은 Jenkins 작업의 동시 배포를 막고 `disableRestartFromStage()`는 중간 단계부터 재시작하는 기능을 끈다. Jenkins는 성공 여부와 관계없이 `deleteDir()`로 작업 공간을 삭제한다. 배포를 다시 시도하면 두 저장소에서 `latest`를 새로 내려받는다.
