# Jenkins 파이프라인 실행 흐름

Jenkins의 일반 Pipeline `docs-hunter/CI`는 **Pipeline script from SCM**으로 [Jenkinsfile](../Jenkinsfile)을 읽는다. Job의 Git Branch Specifier는 `*/main` 하나로 고정한다. 코드를 검증하고 앱과 Codex 이미지를 빌드한 뒤, 앱 이미지로 인수 테스트를 통과하면 두 이미지를 Docker Hub에 게시하고 산출물을 보관한다. 이어서 [운영 배포](../deploy/README.md#운영-배포-절차)를 자동 실행한다. 운영 스모크 테스트는 일반 배포에서 `SMOKE_TEST`를 선택한 경우에만 실행한다.

## 실행 환경과 단계 간 공유

Jenkins Controller가 파이프라인 실행을 조율한다. 전역 `agent { label 'docker-host' }`가 작업 노드를 선택하고 Jenkins가 저장소를 체크아웃한다. 모든 단계의 Docker Agent는 `reuseNode true`로 같은 노드와 작업 공간을 사용한다. **단계가 바뀌면 컨테이너는 교체된다.** 다음 단계에 필요한 파일은 작업 공간에, 서비스 이미지는 호스트 Docker 데몬에 남는다.

| 순서 | 단계 | 실행 이미지 | 다음 단계에 전달하거나 보관하는 결과 |
| --- | --- | --- | --- |
| 1 | Prepare | `docker:29-cli` | Docker CLI와 Compose 플러그인 |
| 2 | Verify | `node:24.20.0-bookworm` | Node, pnpm, 설치된 의존성, 이미지 이름과 태그 |
| 3 | Images | `docker:29-cli` | 호스트에 빌드한 앱 및 Codex 이미지 |
| 4 | Mock acceptance | `mcr.microsoft.com/playwright:v1.66.0-noble` | 같은 이미지로 실행한 인수 테스트 결과 |
| 5 | Publish | `docker:29-cli` | 레지스트리 이미지와 Jenkins 보관 파일 |
| 6 | Deploy Production | `node:24.20.0-bookworm` | 운영 릴리스와 스모크 결과 |

모든 단계에서 `CI=true`이고 `HOME`은 작업 공간의 `.ci-home`이다. Verify부터 Publish까지 각 컨테이너는 호스트의 `/var/run/docker.sock`을 마운트하고 `DOCKER_GID`로 소켓 접근 권한을 얻는다. Verify와 Mock acceptance는 `--network host`를 사용해 호스트의 루프백 주소에 열린 테스트 포트로 접속한다. 소켓 권한, 작업 공간 경로, 테스트 포트와 폴더 설정은 [Jenkins 준비](../deploy/README.md#jenkins-준비)를 따른다.

## 1. Prepare — 공용 도구 준비

Docker 공식 이미지에서 실행 파일 두 개를 작업 공간으로 복사한다.

- `$HOME/bin/docker`는 Verify와 Mock acceptance에서 호스트 Docker 데몬을 호출한다.
- `$HOME/.docker/cli-plugins/docker-compose`는 같은 단계에서 `docker compose` 명령을 제공한다.

두 단계는 `$HOME/bin`을 `PATH` 맨 앞에 추가한다. 덕분에 Node와 Playwright 이미지 안에서도 준비한 도구를 사용할 수 있다.

## 2. Verify — 빌드 식별과 코드 검증

1. 체크아웃한 커밋의 전체 SHA를 `REVISION`에 기록한다. `IMAGE_PREFIX`는 `docs-hunter-ci`, `IMAGE_TAG`는 `<REVISION>-<BUILD_NUMBER>`로 정한다. 같은 커밋을 다시 빌드해도 빌드 번호로 구분할 수 있다.
2. [package.json](../package.json)의 `packageManager`에 지정된 pnpm을 `$HOME`에 설치한다. `pnpm install --frozen-lockfile`은 잠금 파일을 변경하지 않고 의존성을 설치한다.
3. [deploy/test.sh](../deploy/test.sh)가 Docker와 외부 요청을 모의 처리해 이미지 게시, 배포 복구, 스모크 스크립트의 동작을 검사한다. 이 과정에서 운영 서비스에 접속하지 않는다.
4. [deploy/check.sh](../deploy/check.sh)가 [Compose 설정 검사](../deploy/compose-test.mjs)와 타입 검사를 실행한다. 임시 PostgreSQL 17 컨테이너의 준비가 끝나면 접속 주소를 `TEST_DATABASE_URL`로 전달해 `pnpm test`를 실행한다. 스크립트 종료 시 DB 컨테이너를 정리한다.
5. 검증에 사용한 Node 실행 파일을 `$HOME/bin/node`에 복사한다. 이후 Playwright도 같은 Node 버전으로 실행된다.

## 3. Images — 서비스 이미지 빌드

[deploy/compose-build.sh](../deploy/compose-build.sh)가 저장소 루트를 빌드 컨텍스트로 사용한다. [deploy/Dockerfile](../deploy/Dockerfile)에서 웹, 인증, MCP, 워커를 하나의 앱 이미지로 빌드한다. 같은 태그의 `docs-hunter-ci-codex` 이미지는 SDK와 네이티브 CLI를 포함한다.
[이미지 검사](../deploy/check-images.sh)는 네트워크를 끄고 Codex 이미지의 작업 디렉터리를 `apps/codex/agents/` 전체와 재귀 비교한다. 앱의 하네스·SDK 제외 여부, 비루트 CLI 실행과 로그인 없는 게이트웨이의 상태 응답도 검사한다.

호스트 Docker 데몬에 `docs-hunter-ci-app`과 `docs-hunter-ci-codex`를 같은 `<커밋 SHA>-<빌드 번호>` 태그로 저장한다.

## 4. Mock acceptance — 임시 환경에서 인수 테스트

[deploy/compose-test.sh](../deploy/compose-test.sh)는 `SKIP_BUILD=1`로 Images 단계의 결과를 그대로 사용한다.

1. 빌드마다 임의의 Compose 프로젝트 이름과 DB 암호를 만든다. [기본 Compose 설정](../deploy/compose.yaml)에 [테스트 설정](../deploy/compose.test.yaml)을 적용하고 [테스트용 YAML](../apps/acceptance/fixtures.yaml)을 마운트한다.
2. 테스트 설정에만 정의된 임시 PostgreSQL을 시작해 마이그레이션을 실행하고 호스트의 18870 포트에서 웹, 인증, MCP가 준비될 때까지 기다린다.
3. [Playwright 인수 테스트](../apps/acceptance/README.md)가 문서를 접수하고 처리 대기 중인 원문을 확인한다. 이 시점에 `E2E_WORKER_START`로 같은 스크립트를 다시 호출해 모의 공급자를 쓰는 worker를 시작한다. 워커가 처리하기 전과 후의 문서 상태를 순서대로 검사할 수 있다.
4. 스크립트 종료 시 `docker compose down -v --remove-orphans`로 테스트 컨테이너와 네트워크, 볼륨을 정리한다.

## 5. Publish — 이미지 게시와 산출물 보관

앞의 네 단계가 모두 성공하면 Publish를 실행한다. `docs-hunter` 폴더에서 **Expose these properties at build start**를 활성화해 빌드 시작 시점부터 `DOCKER_GID`, `CONTAINER_REGISTRY=docker.io`, `CONTAINER_REPOSITORY=<namespace>/docs-hunter`를 제공한다.

Publish의 `withCredentials` 블록에서만 전역 자격 증명 `gdp-docker-common-credentials`의 Docker Hub 사용자명과 Personal Access Token을 `REGISTRY_USER`, `REGISTRY_PASSWORD`로 [deploy/publish.sh](../deploy/publish.sh)에 전달한다. 스크립트는 두 이미지를 `docker.io/<namespace>/docs-hunter-app`과 `docker.io/<namespace>/docs-hunter-codex`에 같은 `<커밋 SHA>-<빌드 번호>` 태그로 게시한다. 스크립트는 임시 Docker 설정 디렉터리에 로그인 정보를 저장하고 종료 시 삭제한다.

앱과 Codex 이미지의 푸시와 SHA-256 다이제스트 확인이 모두 성공하면 Jenkins가 다음 파일을 보관하고 지문을 기록한다.

- `deploy/images.env`에는 `APP_IMAGE`와 `CODEX_IMAGE`가 `저장소@sha256:다이제스트` 형식으로 기록된다. 이 값으로 게시 당시의 이미지를 지정할 수 있다.
- [deploy/compose.yaml](../deploy/compose.yaml)은 해당 커밋에서 이 변수를 참조하는 서비스 구성이다.

게시 도중 실패하면 이미 푸시한 이미지가 레지스트리에 남을 수 있다. 두 이미지가 모두 게시됐는지 확인할 때는 해당 빌드의 성공 여부와 보관된 `images.env`를 함께 확인한다.

## 6. Deploy Production

CD 컨테이너는 Docker 소켓 없이 기본 브리지 네트워크에서 실행한다. Folder Properties의 `PROD_HOST`와 `PROD_PORT`로 SSH 연결한다. 같은 노드의 호스트 OS에 접속하려면 `PROD_HOST=host.docker.internal`과 실제 SSH 포트를 지정한다. Jenkinsfile이 이 별칭을 Docker의 host-gateway에 연결한다. 배포용 Docker Compose 명령은 호스트의 운영 계정으로 실행한다.

Publish 성공 직후 승인 없이 [production.sh](../deploy/production.sh)를 실행한다. 체크아웃한 HEAD가 빌드 시 가져온 origin/main과 같고 images.env에 같은 커밋과 빌드 번호가 기록돼 있어야 한다. 이 단계에서만 SSH 키와 검증된 호스트 키 파일을 사용한다.

이 단계에서만 `docs-hunter-prod-postgres`의 사용자명과 비밀번호를 읽는다. [database-url.mjs](../deploy/database-url.mjs)가 계정 정보와 `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`로 접속 문자열을 만든다. [production-config.mjs](../deploy/production-config.mjs)가 Folder Properties를 검증하고 기본 YAML의 `auth.web`에 `WEB_URL`을 반영한다. OAuth 발급자는 같은 주소를 사용하고 MCP와 스모크 검사 주소는 여기에 `/mcp`를 붙여 만든다. SSH 표준 입력으로 복구 모드, 스모크 실행 여부, 접속 문자열, 인증 정보를 한 줄씩 전송한 뒤 배포 파일을 전송한다. `BOOTSTRAP=true`이면 `docs-hunter-prod-bootstrap`에서 읽은 사용자 이름과 비밀번호, 초기 프로젝트 이름을 JSON 한 줄로 전송한다. 이 값은 앱 컨테이너의 초기화 명령에 표준 입력으로 전달한다. 일반 배포에서는 `SMOKE_TEST=true`일 때만 `docs-hunter-prod-smoke-token`을 읽어 네 번째 줄로 보낸다. 기본값은 `false`이며 이때는 빈 줄을 보낸다. 토큰은 호스트에서 스모크 프로세스 환경에만 설정한다. 마이그레이션과 서비스 교체, 이전 릴리스 복구에 동일한 `DATABASE_URL`을 사용한다. 접속 문자열은 Jenkins 산출물과 릴리스 파일에 저장하지 않는다.

운영 호스트의 임시 디렉터리에 배포 스크립트, 이미지 목록, Compose 및 생성한 설정을 전송한다. 운영 스모크를 실행할 때만 주소와 프로젝트를 `smoke.env`에 기록하고 임시 디렉터리와 함께 정리한다. `production.env`와 `docs-hunter.yaml`은 릴리스별로 보관해 복구 시 이전 값을 사용한다. 최초 설치는 `BOOTSTRAP`을 선택한 경우에만 허용한다. [deploy.sh](../deploy/deploy.sh)가 기존 PostgreSQL에 마이그레이션을 실행하고 서비스를 갱신한다. 최초 설치는 Compose 준비 확인 후 [첫 계정과 프로젝트 권한 설정](../apps/mcp/src/bootstrap.ts)에 성공해야 `current`를 갱신한다. `SMOKE_PROJECT`는 사용하지 않는다. 일반 배포는 [운영 절차](../deploy/README.md)에 따라 기존 워커 종료 후 중단된 렌더링을 다시 대기열에 넣는다. 서비스 준비 확인 후 `current`를 갱신한다. `SMOKE_TEST`를 선택하면 운영 스모크까지 성공해야 `current`를 갱신한다. 원격 명령이 실패하면 빌드도 실패한다. 이미 게시한 이미지와 보관한 파일은 유지된다.

## 실패와 종료 처리

단계가 실패하면 후속 단계는 실행되지 않는다. `disableConcurrentBuilds()`는 같은 Jenkins 작업의 동시 실행을 막고, `disableRestartFromStage()`는 중간 단계부터 다시 시작하는 기능을 끈다. 실패 원인을 해결한 뒤 새 빌드를 시작하면 Prepare부터 다시 실행한다.

Verify에서 태그를 설정한 뒤에는 빌드 성공 여부와 관계없이 `post`의 `cleanup`에서 호스트의 [cleanup-images.sh](../deploy/cleanup-images.sh)를 실행한다. 이 작업이 단독으로 사용하는 `docs-hunter-ci-app`, `docs-hunter-ci-codex`와 게시용 두 저장소에서 `<커밋 SHA 40자리>-<빌드 번호>` 형식의 로컬 태그를 정리한다. 이전 빌드와 게시 도중 실패한 빌드도 포함한다.

실행 중이거나 중지된 컨테이너가 참조하는 이미지 ID는 건너뛴다. 다음 배포에서 컨테이너를 교체하면 이전 이미지도 정리 대상이 된다. 태그를 강제로 삭제하지 않으며 레지스트리, Jenkins 산출물, 빌드 캐시는 유지한다. 이미지나 컨테이너 목록을 조회하지 못하면 삭제를 시작하지 않는다. 정리 스크립트가 실패하면 경고를 남기고, `deleteDir()`로 작업 공간과 `.ci-home`을 삭제한다.
