# GitHub Actions CI와 Jenkins CD 실행 흐름

[GitHub Actions CI](../.github/workflows/ci.yml)는 `main`에서 `workflow_dispatch`로만 실행한다. [Jenkins CD](../Jenkinsfile)는 매분 운영 호스트에서 Docker Hub의 두 `latest` 다이제스트를 확인한다. 사용자가 직접 배포할 수도 있다. CI에서 Jenkins를 호출하지 않는다. 설정값과 실행 순서는 [운영 가이드](../deploy/README.md)를 따른다.

## GitHub Actions CI

하나의 GitHub 호스팅 Ubuntu 24.04 러너에서 작업 공간과 Docker 데몬을 공유한다. 버전 커밋을 위해 `contents: write`를 부여한다. 체크아웃 후 Git 인증 정보는 남기지 않고 푸시 단계에서만 Git 자격 증명 도우미에 토큰을 전달한다. 이미지 이름은 `docs-hunter-ci-app`, `docs-hunter-ci-codex`다. 필수 입력 `version`을 `IMAGE_TAG`로 사용한다. 실행을 구별하기 위해 `IMAGE_REVISION`에 커밋 SHA를, `IMAGE_BUILD`에 `<run_id>-<run_attempt>`를 기록한다.

### Prepare와 Verify

동시 실행 잠금을 얻은 후 최신 `main`과 전체 이력을 체크아웃한다. [prepare-version.sh](../deploy/prepare-version.sh)가 [버전 형식](../deploy/README.md#버전-입력과-재시도)을 검사하고 루트 `package.json`의 첫 번째 부모를 따라 버전 이력을 확인한다. 일반 버전은 이미 사용한 값이면 중단한다. [version.mjs](../deploy/version.mjs)로 루트와 각 워크스페이스의 `package.json`을 갱신하고 변경된 파일만 러너에서 커밋한다. 이때의 HEAD를 `IMAGE_REVISION`으로 사용한다.

의존성을 설치하기 전에 [publish.sh](../deploy/publish.sh)의 `--check` 모드에서 Docker Buildx로 앱과 Codex의 버전 태그를 조회한다. 두 태그가 모두 없다고 확인한 경우에만 진행한다. 조회 오류가 나면 중단한다. 대문자 `-SNAPSHOT`으로 끝나는 버전은 Git과 레지스트리의 중복 검사를 생략한다. 같은 스냅샷을 다시 빌드할 때 버전 변경이 없으면 기존 커밋을 사용한다.

1. [package.json](../package.json)의 Node와 pnpm 버전을 사용한다. Corepack으로 pnpm을 활성화하고 `pnpm install --frozen-lockfile`로 의존성을 설치한다. 인수 테스트에 고정된 Playwright 버전에 맞춰 Chromium과 시스템 의존성을 설치한다.
2. [deploy/test.sh](../deploy/test.sh)가 이미지 게시와 폴링, 다이제스트 고정, 실패 조합 차단 및 재개, 수동 배포, 복구와 스모크 동작을 검사한다. 외부 서비스와 운영 호스트는 모의 처리한다.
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

Jenkins는 GitHub Actions의 실행 상태나 산출물에 의존하지 않는다. 두 태그가 갱신된 뒤 산출물 업로드만 실패해도 새 이미지로 배포할 수 있다. 러너의 로컬 이미지와 작업 공간은 작업 종료 시 폐기된다.

## Jenkins CD

일반 Pipeline은 **Pipeline script from SCM**과 Branch Specifier `*/main`으로 설정한다. `docker-host` 노드에서 체크아웃하고 같은 작업 공간의 `node:24.20.0-bookworm` 컨테이너에서 실행한다. [production.sh](../deploy/production.sh)는 두 SSH 연결 모두 체크아웃한 HEAD가 빌드 시 가져온 `origin/main`과 같은지 확인한다.

컨테이너는 Docker 소켓 없이 기본 브리지 네트워크에서 실행한다. Folder Properties의 `PROD_HOST`와 `PROD_PORT`로 SSH 연결한다. 같은 노드의 호스트 OS에 접속하려면 `PROD_HOST=host.docker.internal`과 실제 SSH 포트를 지정한다. Jenkinsfile이 이 별칭을 Docker의 host-gateway에 연결한다. SSH 키와 검증된 호스트 키 파일을 사용한다. Docker와 Compose 명령은 호스트의 배포 계정으로 실행한다.

### 실행 원인과 폴링

[Jenkins 기본 cron](https://www.jenkins.io/doc/book/pipeline/syntax/#triggers) 하나를 사용한다. `H/1 * * * *`의 1은 [Jenkins에서 간격을 생략했을 때와 같은 값](https://github.com/jenkinsci/jenkins/blob/master/core/src/main/java/hudson/scheduler/BaseParser.java#L93-L113)이다. 매시 한 분만 선택되므로 같은 트리거에 `* * * * *`도 지정한다. [CronTabList](https://github.com/jenkinsci/jenkins/blob/master/core/src/main/java/hudson/scheduler/CronTabList.java#L48-L57)가 일치하는 줄을 찾으면 즉시 반환해 매분 한 번 실행된다.

[Jenkins 빌드 원인](https://www.jenkins.io/doc/pipeline/examples/#get-build-cause)을 확인한다. 타이머(`TimerTriggerCause`)가 포함되면 항상 자동 경로를 사용한다. `BOOTSTRAP`, `MIGRATE_DOCUMENT_VOLUME`, `SMOKE_TEST`는 모두 꺼진다. 사용자 실행(`UserIdCause`)은 폴링 없이 수동 배포하고 그 밖의 원인은 거부한다.

타이머의 첫 번째 SSH 연결에서는 `production.sh --poll`이 조회와 검증에 필요한 스크립트만 임시 디렉터리로 전송한다. [deploy.sh](../deploy/deploy.sh)는 운영 호스트의 `/srv/docs-hunter/deploy.lock`을 잡고 다음 순서로 확인한다.

1. `auto-deploy.paused`가 있거나 최초 설치 전이면 정상 종료한다. 기존 Compose가 일반 배포와 호환되고 `current/images.env`에 두 개의 고정된 참조가 있어야 한다. 이 파일은 셸로 실행하지 않는다.
2. [docker-hub.mjs](../deploy/docker-hub.mjs)가 운영 계정의 Docker 설정이나 자격 증명 도우미에서 읽기 전용 로그인을 가져온다. 공개 저장소는 익명으로도 [두 저장소의 pull 범위 토큰](https://docs.docker.com/reference/api/registry/auth/#requesting-a-token)을 요청할 수 있다. 비밀값을 인자나 로그로 보내지 않고 인증 서버와 레지스트리 주소를 고정한다. 리다이렉트를 차단하고 요청별 제한 시간을 10초로 둔다.
3. `registry-1.docker.io/v2/<저장소>-{app,codex}/manifests/latest`에 각각 `HEAD` 요청을 보낸다. Docker와 OCI의 이미지 manifest 및 목록을 허용한다. 두 응답 모두 HTTP 200이고 `Docker-Content-Digest`가 `sha256:`과 소문자 16진수 64자여야 한다.
4. 현재와 같거나 한쪽만 바뀌었거나 실패한 조합이면 정상 종료한다. 두 다이제스트가 모두 바뀐 경우에만 [pull-latest.sh](../deploy/pull-latest.sh)가 로컬에 없는 이미지를 `저장소@sha256:…`로 받고 [image-labels.sh](../deploy/image-labels.sh)로 라벨을 읽는다. 버전, 커밋, CI 실행 ID와 시도 번호가 모두 일치하고 커밋은 `origin/main`과 같아야 한다. 대문자 `-SNAPSHOT`으로 끝나는 버전은 거절한다.
5. 성공하면 현재 릴리스 디렉터리의 장치 번호·inode와 두 다이제스트만 표준 출력으로 돌려준다. 결과가 없으면 릴리스를 만들거나 DB에 접근하지 않고 끝낸다. SSH·레지스트리 조회, 형식 또는 라벨 검사에 실패하면 빌드를 `UNSTABLE`로 표시하고 다음 타이머에서 다시 조회한다.

### Deploy Production

검증을 통과한 타이머 실행과 수동 실행에서만 `@hunter/auth`의 운영 의존성을 잠금 파일 기준으로 설치한다. 설치 스크립트는 실행하지 않는다. [production-config.mjs](../deploy/production-config.mjs)가 YAML 라이브러리로 기본 설정의 `auth.web`에 `WEB_URL`을 반영한다. OAuth 발급자는 같은 주소를 사용하고 MCP와 스모크 검사 주소에는 `/mcp`를 붙인다.

이때만 `docs-hunter-prod-postgres`를 읽고 [database-url.mjs](../deploy/database-url.mjs)가 계정 정보와 `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`로 접속 문자열을 만든다. 저장소, 커밋, 복구 모드, 자동 배포 시 검증한 조합, 스모크 실행 여부, 접속 문자열과 선택한 인증 정보를 SSH 표준 입력으로 전송한다. 마이그레이션과 서비스 교체, 이전 릴리스 복구에 같은 `DATABASE_URL`을 사용한다. 접속 문자열은 Jenkins 산출물과 릴리스 파일에 저장하지 않는다.

수동 `BOOTSTRAP`이면 `docs-hunter-prod-bootstrap`에서 읽은 사용자 이름과 비밀번호, 초기 프로젝트 이름을 JSON 한 줄로 전송해 앱 초기화 명령의 표준 입력으로 전달한다. 수동 일반 배포에서 `SMOKE_TEST=true`일 때만 `docs-hunter-prod-smoke-token`을 읽어 스모크 프로세스 환경에 설정한다. 스모크 주소와 프로젝트를 담은 `smoke.env`는 원격 임시 디렉터리와 함께 정리한다.

자동 배포는 `production.sh --auto`가 다시 SSH로 연결한다. 호스트가 잠금을 다시 얻은 뒤 일시 중지, 현재 릴리스 교체, 중복 배포와 실패 기록을 확인한다. 첫 연결에서 검증한 다이제스트로만 라벨을 재검사하고, 캐시에서 사라진 이미지도 같은 다이제스트로 받는다. 수동 배포는 잠금 아래 두 `latest`를 새로 받아 동일한 라벨 검사를 거친다. 두 경로 모두 릴리스별로 `images.env`, `compose.yaml`, `production.env`, `docs-hunter.yaml`을 보관한다. 마이그레이션과 기동에는 해당 릴리스의 다이제스트를, 복구에는 이전 릴리스의 다이제스트와 설정을 사용한다.

### 문서 볼륨 전환과 일반 배포

`MIGRATE_DOCUMENT_VOLUME`은 기본값이 `false`인 일회성 전환 옵션이다. `BOOTSTRAP`과 동시에 선택할 수 없다. 기존 외부 DB 기반 릴리스에 `DOCUMENT_ROOT`가 없을 때만 [문서 볼륨 전환](../deploy/README.md#문서-볼륨으로-첫-전환)을 허용한다. 일반 배포에서 이 릴리스는 계속 차단한다.

전환 시 운영자가 쓰기를 차단한다. Jenkins는 SSH로 `volume` 모드를 전달한다. [volume.sh](../deploy/volume.sh)가 이전 앱의 DB 주소, 대기열과 볼륨 여유 공간을 확인하고 서비스를 중지한다. 작업 상태와 여유 공간을 다시 확인하고 이관 전 문서의 SHA-256을 계산한 뒤 마이그레이션을 시작한다. 이후 모든 버전의 파일을 다시 읽어 비교하고 서비스 기동과 선택적 스모크를 거쳐 `current`를 갱신한다. 서비스 중지부터 마이그레이션 호출 직전까지 실패하면 이전 릴리스 기동을 시도한다. 호출 이후에는 구버전이 동작하지 않을 수 있으므로 서비스를 중지하고 운영자 복구를 요청한다.

일반 배포와 최초 설치에서는 기존 PostgreSQL에 마이그레이션을 실행하고 서비스를 갱신한다. 최초 설치는 Compose 준비 확인 후 [첫 계정과 프로젝트 권한 설정](../apps/mcp/src/bootstrap.ts)에 성공해야 `current`를 갱신한다. `SMOKE_PROJECT`는 사용하지 않는다. 일반 배포는 [운영 절차](../deploy/README.md)에 따라 기존 워커 종료 후 중단된 렌더링을 다시 대기열에 넣는다. 서비스 준비 확인 후 `current`를 갱신한다. `SMOKE_TEST`를 선택하면 운영 스모크까지 성공해야 `current`를 갱신한다. 실제 배포 명령이 실패하면 빌드를 실패로 처리한다. 이미 게시한 이미지와 보관한 파일은 유지된다.

## 실패와 종료 처리

일반 배포는 검증 후 릴리스를 만들기 전에 잠금 안에서 두 다이제스트로 이름을 붙인 빈 파일 `failed.<app>_<codex>`를 만든다. 성공해 `current`를 교체한 뒤 해당 파일을 삭제한다. 실패, 복구 또는 강제 종료 시 남은 파일이 동일 조합의 자동 재시도를 막는다. 다른 조합은 독립적으로 배포할 수 있다. 조회 실패는 이 파일을 만들지 않는다. 일시 중지와 수동 재시도는 [운영 절차](../deploy/README.md#자동-배포-중지와-수동-재배포)를 따른다.

`disableConcurrentBuilds()`는 같은 Jenkins 작업의 동시 실행을 막고 `disableRestartFromStage()`는 중간 단계부터 재시작하는 기능을 끈다. 최근 빌드 240건을 보관하며 성공 여부와 관계없이 `deleteDir()`로 작업 공간을 삭제한다. 실행 간 비교와 재시도 차단에는 운영 호스트의 상태만 사용한다.
