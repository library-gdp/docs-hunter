# Jenkins 파이프라인 실행 흐름

[Jenkinsfile](../Jenkinsfile)은 코드를 검증하고 앱과 Codex 이미지를 빌드한 뒤, 앱 이미지로 인수 테스트를 실행한다. **PR과 일반 브랜치 빌드는 인수 테스트까지 진행한다.** PR이 아닌 `main` 빌드는 테스트를 통과하면 이미지 게시와 산출물 보관까지 진행한다. 운영 배포와 스모크 테스트는 [별도 운영 절차](../deploy/README.md#별도-운영-배포-절차)에서 수행한다.

## 실행 환경과 단계 간 공유

Jenkins Controller가 파이프라인 실행을 조율한다. 전역 `agent { label 'docker-host' }`가 작업 노드를 선택하고 Jenkins가 저장소를 체크아웃한다. 각 단계의 Docker Agent는 `reuseNode true`로 같은 노드와 작업 공간을 사용한다. **단계가 바뀌면 컨테이너는 교체된다.** 다음 단계에 필요한 파일은 작업 공간에, 서비스 이미지는 호스트 Docker 데몬에 남는다.

| 순서 | 단계 | 실행 이미지 | 다음 단계에 전달하거나 보관하는 결과 |
| --- | --- | --- | --- |
| 1 | Prepare | `docker:29-cli` | Docker CLI와 Compose 플러그인 |
| 2 | Verify | `node:24.20.0-bookworm` | Node, pnpm, 설치된 의존성, 이미지 이름과 태그 |
| 3 | Images | `docker:29-cli` | 호스트에 빌드한 앱 및 Codex 이미지 |
| 4 | Mock acceptance | `mcr.microsoft.com/playwright:v1.66.0-noble` | 같은 이미지로 실행한 인수 테스트 결과 |
| 5 | Publish | `docker:29-cli` | 레지스트리 이미지와 Jenkins 보관 파일 |

모든 단계에서 `CI=true`이고 `HOME`은 작업 공간의 `.ci-home`이다. Prepare 이후 각 컨테이너는 호스트의 `/var/run/docker.sock`을 마운트하고 `DOCKER_GID`로 소켓 접근 권한을 얻는다. Verify와 Mock acceptance는 `--network host`를 사용해 호스트의 루프백 주소에 열린 테스트 포트로 접속한다. 소켓 권한, 작업 공간 경로, 테스트 포트와 PR 격리 방법은 [Jenkins 준비](../deploy/README.md#jenkins-준비)를 따른다.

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
[이미지 검사](../deploy/check-images.sh)는 네트워크를 끄고 앱의 SDK 제외 여부, 비루트 CLI 실행과 로그인 없는 게이트웨이의 상태 응답을 검사한다.

통합 이미지의 로컬 이름은 `docs-hunter-ci-app:<커밋 SHA>-<빌드 번호>`다. 이 단계에서는 통합 이미지를 호스트 Docker 데몬에 저장한다. 이후 두 단계가 같은 태그로 이미지를 찾는다.

## 4. Mock acceptance — 임시 환경에서 인수 테스트

[deploy/compose-test.sh](../deploy/compose-test.sh)는 `SKIP_BUILD=1`로 Images 단계의 결과를 그대로 사용한다.

1. 빌드마다 임의의 Compose 프로젝트 이름과 DB 암호를 만든다. [기본 Compose 설정](../deploy/compose.yaml)에 [테스트 설정](../deploy/compose.test.yaml)을 적용하고 [테스트용 YAML](../apps/acceptance/fixtures.yaml)을 마운트한다.
2. 별도의 PostgreSQL을 시작해 마이그레이션을 실행하고 통합 앱의 8870 포트에서 웹, 인증, MCP가 준비될 때까지 기다린다.
3. [Playwright 인수 테스트](../apps/acceptance/README.md)가 문서를 접수하고 처리 대기 중인 원문을 확인한다. 이 시점에 `E2E_WORKER_START`로 같은 스크립트를 다시 호출해 모의 공급자를 쓰는 worker를 시작한다. 워커가 처리하기 전과 후의 문서 상태를 순서대로 검사할 수 있다.
4. 스크립트 종료 시 `docker compose down -v --remove-orphans`로 테스트 컨테이너와 네트워크, 볼륨을 정리한다.

## 5. Publish — 이미지 게시와 산출물 보관

Jenkins는 `beforeAgent true`로 컨테이너를 시작하기 전에 브랜치가 `main`이고 `CHANGE_ID`가 비어 있는지 확인한다. 조건을 만족할 때만 `docs-hunter-registry` 자격 증명을 [deploy/publish.sh](../deploy/publish.sh)에 전달한다.

| Jenkins 설정 | 예시 | 용도 |
| --- | --- | --- |
| `CONTAINER_REGISTRY` | `registry.example.org:5000` | 프로토콜을 제외한 로그인 대상 호스트와 선택적 포트 |
| `CONTAINER_REPOSITORY` | `team/docs-hunter` | 서비스 이름 앞에 붙이는 저장소 경로 |
| `docs-hunter-registry` | 사용자 이름과 암호 | `REGISTRY_USER`, `REGISTRY_PASSWORD`로 게시 중에만 주입 |

위 설정이면 통합 이미지는 `registry.example.org:5000/team/docs-hunter-app:<커밋 SHA>-<빌드 번호>`로 게시된다. 스크립트는 임시 Docker 설정 디렉터리에 로그인 정보를 저장하고 종료 시 삭제한다.

앱과 Codex 이미지의 푸시와 SHA-256 다이제스트 확인이 모두 성공하면 Jenkins가 다음 파일을 보관하고 지문을 기록한다.

- `deploy/images.env`에는 `APP_IMAGE`와 `CODEX_IMAGE`가 `저장소@sha256:다이제스트` 형식으로 기록된다. 이 값으로 게시 당시의 이미지를 지정할 수 있다.
- [deploy/compose.yaml](../deploy/compose.yaml)은 해당 커밋에서 이 변수를 참조하는 서비스 구성이다.

게시 도중 실패하면 이미 푸시한 이미지가 레지스트리에 남을 수 있다. 앱이 게시됐는지 확인할 때는 해당 빌드의 성공 여부와 보관된 `images.env`를 함께 확인한다.

## 실패와 종료 처리

단계가 실패하면 후속 단계는 실행되지 않는다. `disableConcurrentBuilds()`는 같은 Jenkins 작업의 동시 실행을 막고, `disableRestartFromStage()`는 중간 단계부터 다시 시작하는 기능을 끈다. 실패 원인을 해결한 뒤 새 빌드를 시작하면 Prepare부터 다시 실행한다.

성공 여부와 관계없이 `post`의 `cleanup`에서 `deleteDir()`가 작업 공간과 `.ci-home`을 삭제한다. Jenkins에 이미 보관된 산출물과 호스트 Docker 데몬의 이미지 및 빌드 캐시는 이 정리 대상에 포함되지 않는다.
