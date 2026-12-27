# GitHub Actions CI와 Jenkins 운영 배포

Linux에서 Python 3과 unzip을 준비한다. 루트에서 `pnpm install --frozen-lockfile`로 의존성을 설치한 뒤 `bash deploy/test.sh`로 GitHub API, 레지스트리, Docker, SSH와 외부 요청을 대체한 오프라인 테스트를 실행한다. 다이제스트 저장, 최초 설치, 미확인 스키마 차단, 마이그레이션 실패 시 갱신 중단, 스모크 실패 시 이전 조합 복구와 실패 반환, 태그 거절, 문서 렌더링 성공과 실패를 검사한다.

`node deploy/compose-test.mjs`는 Docker 데몬이나 로그인 없이 Compose CLI로 포트와 운영 앱의 마운트·권한과 모의 환경의 격리를 확인한다.

## GitHub Actions 준비

1. Docker Hub에 `<namespace>/docs-hunter-app`과 `<namespace>/docs-hunter-codex` 저장소를 준비한다. 두 저장소 모두 `latest`는 덮어쓰기를 허용하고 실행별 태그는 변경되지 않도록 보호한다. 복구에 필요한 다이제스트를 보존한다. 기본 러너는 Linux amd64 이미지를 빌드하므로 운영 호스트 아키텍처를 확인한다.
2. GitHub 저장소 **Settings → Environments**에서 `docker-hub` 환경을 만든다. **Deployment branches and tags**에서 브랜치 `main`만 허용한다. 아래 값을 이 환경의 Variables와 Secrets에 등록한다.

| 구분 | 이름 | 설정값 |
| --- | --- | --- |
| Variable | `CONTAINER_REPOSITORY` | 필수. `<namespace>/docs-hunter` 형식. 사용자 또는 조직 이름을 사용하고 레지스트리 주소와 `-app`, `-codex` 접미사는 생략한다. |
| Variable | `CONTAINER_REGISTRY` | 선택. 생략하면 `docker.io` |
| Secret | `REGISTRY_USER` | Docker Hub 토큰을 발급한 사용자명 |
| Secret | `REGISTRY_PASSWORD` | 위 두 저장소에 게시 가능한 Docker Hub Personal Access Token (Read & Write) |

3. [CI 워크플로](../.github/workflows/ci.yml)가 기본 브랜치에 반영된 후 **Actions → CI → Run workflow**에서 `main`을 선택한다. 별도 입력값은 없다. push나 PR로 실행되지 않는다. GitHub에 Jenkins 접속 정보, 운영 SSH 키, DB 암호나 Codex 자격 증명을 등록하지 않는다.
4. 성공한 실행의 Summary에서 `CI_RUN_ID`를 복사한다. 실행 URL의 `/actions/runs/<숫자>`에 있는 ID이며 화면의 `#번호`와 다르다. Jenkins에서 이 ID로 [운영 배포](#운영-배포-절차)를 별도로 시작한다.

## Jenkins 준비

### 1. 플러그인과 Agent 준비

- Controller에 Pipeline, Git, Docker Pipeline, Credentials Binding, Folders와 [Folder Properties Plugin](https://plugins.jenkins.io/folder-properties/)을 설치한다. Folder Properties는 **Expose these properties at build start** 옵션을 지원하는 버전을 사용한다.
- 운영 애플리케이션을 실행할 Linux Agent 한 대에만 `docker-host` 라벨을 지정한다. Agent 계정에 Git과 로컬 Docker Engine 25 이상, 소켓 접근 권한을 준비한다. Controller에는 Docker가 필요 없다.
- 두 단계 모두 `node:24.20.0-bookworm`과 같은 작업 공간을 사용한다. 컨테이너에서 GitHub API와 산출물 다운로드 주소, npm 레지스트리에 접근할 수 있어야 한다. Docker 소켓은 컨테이너에 마운트하지 않는다.

### 2. Folder 생성과 환경 변수 등록

Jenkins 대시보드에서 **New Item → Folder**를 선택해 `docs-hunter`를 만든다. 운영 자격 증명을 사용하므로 이 폴더에는 신뢰하는 배포 작업만 두고 폴더 설정과 작업 생성·수정 권한을 제한한다.

`docs-hunter`의 **Configure → Folder Properties**에서 다음 값을 추가한다.

| 이름 | 값 |
| --- | --- |
| `PROD_HOST` | 같은 노드로 접속할 때 `host.docker.internal`. 사용자명과 포트를 제외한 호스트명 또는 IP |
| `PROD_PORT` | 호스트 OS의 실제 SSH 포트 번호(1–65535). 예시 값은 `2222` |
| `POSTGRES_HOST` | 운영 앱과 워커에서 접근 가능한 DB 호스트명 또는 IP. 예시 `docs-hunter-postgres` |
| `POSTGRES_PORT` | PostgreSQL 컨테이너의 내부 포트. 예시 `5432` |
| `POSTGRES_DB` | 운영 데이터베이스 이름. 예시 `hunter` |
| `CODEX_HOME` | 호스트의 전용 로그인 디렉터리 절대 경로. 예시 `/var/lib/docs-hunter/codex`. 경로 요소에는 영문, 숫자, 점, 밑줄, 하이픈 사용 |
| `CODEX_UID`, `CODEX_GID` | 전용 계정의 양수 UID와 GID를 각각 등록. 예시 `1001`, `1001` |
| `WEB_URL` | 웹 HTTPS origin. 예시 `https://docs.example.com`. 경로와 끝 슬래시를 붙이지 않는다. |
| `BOOTSTRAP_PROJECT` | 최초 설치 시 만들 프로젝트 이름. 생략하면 `docs-hunter`. 슬래시와 역슬래시는 허용하지 않는다. |
| `SMOKE_PROJECT` | 일반 배포에서 `SMOKE_TEST=true`일 때만 필요한 프로젝트. 예시 `smoke-test` |

**Expose these properties at build start**를 활성화하고 저장한다. 기존 CI용 `DOCKER_GID`, `CONTAINER_REGISTRY`, `CONTAINER_REPOSITORY`와 게시용 `gdp-docker-common-credentials`는 이 Pipeline에서 더 이상 사용하지 않는다.

### 3. GitHub Actions 읽기 자격 증명

`docs-hunter` 폴더의 Credentials에 **Secret text** 형식으로 ID `docs-hunter-actions-read`를 등록한다. `library-gdp/docs-hunter`만 선택한 GitHub fine-grained personal access token에 **Actions → Read-only** 권한을 부여한다. [실행 정보](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run)와 [산출물 다운로드](https://docs.github.com/en/rest/actions/artifacts#download-an-artifact)에 사용하며, Git 체크아웃 인증은 별도다.

### 4. 운영 SSH 설정

Deploy Production은 같은 노드에서 `node:24.20.0-bookworm` 컨테이너를 실행한다. `host.docker.internal`은 Docker의 `host-gateway`를 가리킨다. 컨테이너에서 `PROD_HOST`의 `PROD_PORT`로 연결할 수 있도록 리스닝 주소와 방화벽을 확인한다. SSH 클라이언트가 Agent UID를 조회할 수 있도록 호스트의 `/etc/passwd`를 읽기 전용으로 마운트한다.

호스트 OS에 SSH 서버를 준비한다. 운영 계정에 배포용 공개 키를 등록하고 비대화형 SSH 세션에서 Docker와 Node 24, tar를 실행할 수 있게 한다. Jenkins의 신뢰된 작업 전용 폴더에 다음 자격 증명을 등록한다.

- `docs-hunter-prod-ssh`는 **SSH Username with private key** 형식이다. Username에 호스트 OS의 배포 계정명을, Private Key에 CD 컨테이너가 사용할 비대화형 인증용 클라이언트 개인 키를 등록한다. 짝이 되는 공개 키를 배포 계정의 `~/.ssh/authorized_keys`에 추가한다. SSH 서버의 호스트 개인 키는 Jenkins에 복사하지 않는다.
- `docs-hunter-prod-known-hosts`는 **Secret file** 형식이다. 배포 대상의 신뢰할 수 있는 콘솔에서 아래처럼 SSH 서버의 호스트 공개 키로 만든 `known_hosts` 파일을 업로드한다. 서버가 다른 종류의 키를 사용하면 실제 사용 중인 호스트 공개 키 파일로 바꾼다.

```bash
PROD_HOST=host.docker.internal
PROD_PORT=2222  # Jenkins에 등록할 실제 포트로 변경
target="$PROD_HOST"
if [ "$PROD_PORT" != 22 ]; then target="[$PROD_HOST]:$PROD_PORT"; fi
awk -v target="$target" '{print target, $1, $2}' /etc/ssh/ssh_host_ed25519_key.pub > docs-hunter-known_hosts
ssh-keygen -F "$target" -f docs-hunter-known_hosts
```

호스트명, 포트 또는 서버 키가 바뀌면 파일을 다시 생성해 Jenkins 자격 증명을 갱신한다.

### 5. 운영 자격 증명

최초 설치 전에 Jenkins의 `docs-hunter` 폴더에 **Username with password** 형식으로 ID `docs-hunter-prod-bootstrap`을 등록한다. Username과 Password에 Web과 MCP에서 사용할 첫 사용자의 아이디와 비밀번호를 입력한다. 두 값 모두 줄바꿈 없이 입력한다. `AUTH_USERNAME`, `AUTH_PASSWORD`를 Folder Properties나 서버 환경 파일에 따로 설정할 필요가 없다. 일반 배포는 이 자격 증명을 읽지 않는다.

운영 스모크를 처음 활성화하기 전에 `docs-hunter` 폴더에 **Secret text** 형식으로 ID `docs-hunter-prod-smoke-token`을 등록한다. 스모크 프로젝트 읽기와 쓰기만 허용한 계정의 MCP 액세스 토큰을 사용한다. 만료 전에 갱신한다.

`docs-hunter` 폴더의 Credentials에 **Username with password** 형식으로 ID `docs-hunter-prod-postgres`를 등록한다. Username에는 마이그레이션 권한이 있는 운영 DB 계정, Password에는 인코딩 전 비밀번호를 입력한다. Deploy Production에서만 `POSTGRES_USER`와 `POSTGRES_PASSWORD`로 바인딩한다.

운영 호스트에서 `docker network inspect docs-hunter-net`으로 외부 네트워크와 독립 PostgreSQL 컨테이너의 연결을 확인한다. Compose는 이 네트워크를 생성하거나 삭제하지 않는다. 앱, 마이그레이션, 워커와 Codex가 같은 네트워크에서 DB에 직접 연결하므로 `POSTGRES_HOST=docs-hunter-postgres`, `POSTGRES_PORT=5432`처럼 컨테이너 이름과 내부 포트를 지정한다. 게이트웨이 포트는 이 네트워크에서도 접근할 수 있으므로 참여 서비스를 제한한다. 인수 테스트는 프로젝트별 네트워크와 임시 DB를 사용한다.

운영 앱은 외부 네트워크 `app-services`에도 연결한다. 배포 전에 운영 호스트에서 `docker network inspect app-services`로 네트워크가 존재하는지 확인한다.

처음 전환할 때는 이전 릴리스도 같은 접속 정보로 복구할 수 있어야 한다. 이전 Compose가 `docs-hunter-net`을 사용하지 않는다면 기존 접속 주소를 유지한 채 새 Compose를 먼저 배포하고 성공 후 다음 빌드에서 컨테이너 이름으로 변경한다.

### 6. 일반 Pipeline 생성

1. `docs-hunter` 폴더 안에서 **New Item**을 열고 이름을 `CD`로 입력한 뒤 **Pipeline**을 선택한다. 기존 `docs-hunter/CI` 작업을 전환해도 된다. 자동 실행 트리거는 끈다.
2. **Pipeline → Definition**을 **Pipeline script from SCM**으로 지정한다. **SCM**은 **Git**, **Repository URL**은 `https://github.com/library-gdp/docs-hunter.git`으로 설정한다. 인증이 필요하면 별도의 Git 읽기 자격 증명을 선택한다.
3. **Branches to build → Branch Specifier**에는 `*/main` 하나만 두고 **Script Path**를 `Jenkinsfile`로 지정해 저장한다. 이 작업의 SCM 설정에서 빌드 대상을 제한하며 PR이나 브랜치별 작업은 생성하지 않는다.
4. 새 작업에 매개변수가 보이지 않으면 **Build Now**로 Jenkinsfile을 한 번 읽힌다. `CI_RUN_ID`가 비어 있으면 배포 전에 중단된다.

## 운영 배포 절차

[GitHub Actions 준비](#github-actions-준비)를 마치고 아래 운영 준비 사항을 확인한다. **Jenkins → docs-hunter/CD → Build with Parameters**에서 `CI_RUN_ID`를 입력하고 필요에 따라 `BOOTSTRAP`, `SMOKE_TEST`를 선택한다. 실행 권한을 제한한다.

Jenkins는 체크아웃한 `main` 커밋과 일치하는 [수동 CI의 최신 시도](../docs/jenkins-pipeline.md)만 허용한다. CI 이후 `main`이 변경됐거나 산출물이 만료됐다면 현재 `main`에서 CI를 다시 실행한다. 같은 실행을 재시도하면 ID가 유지되고 시도 번호가 바뀐다. 최신 시도가 실패했거나 진행 중이면 배포하지 않는다.

운영 호스트에는 Docker, Compose, 읽기 전용 레지스트리 로그인, Node 24, Bash, GNU coreutils, flock이 필요하다. 작업 공간과 분리된 `/srv/docs-hunter`를 운영 계정만 읽고 쓰게 한다. TLS 프록시는 서비스 도메인의 Host와 경로를 유지해 `127.0.0.1:8870`으로 전달한다. 기존 PostgreSQL의 백업과 가용성은 배포와 별도로 관리한다.

### 운영 파일과 사전 준비

[서버 Codex 로그인](../README.md#운영-compose)은 운영 호스트의 전용 계정으로 유지한다. Jenkins는 [기본 YAML](../docs-hunter.yaml)의 `auth.web`만 `WEB_URL`로 교체한다. OAuth 발급자는 이 주소를 그대로 사용하고 MCP와 스모크 검사는 여기에 `/mcp`를 붙인다. 기존 `AUTH_ISSUER`, `MCP_URL`, `SMOKE_MCP_URL`은 사용하지 않으므로 Folder Properties에서 삭제해도 된다. 각 릴리스에 이 YAML과 Codex 경로·UID·GID가 담긴 `production.env`를 저장한다. YAML은 컨테이너 사용자가 읽을 수 있도록 0644로 두며 상위 릴리스 디렉터리는 0700이다. DB 접속 문자열과 스모크 토큰은 파일에 기록하지 않는다.

기존 설치에서 처음 전환할 때는 이전 릴리스 복구용으로 호스트의 공용 `production.env`와 지정된 YAML을 유지한다. 전환 후에는 Jenkins 설정을 변경하고 다시 빌드한다. Jenkins는 공용 `smoke.env`를 읽지 않는다. 수동 배포는 기존처럼 루트의 `production.env`(DB 접속 문자열과 `CONFIG_FILE` 포함)와 `smoke.env`(주소, 프로젝트, 토큰)를 사용한다. 두 파일은 0600으로 관리한다.

1. main 반영 전에 별도 격리 환경에서 [실제 공급자 검증](../docs/tech-stack.md)을 끝낸다. 운영 DB 백업을 복원한 환경에서 새 스키마에 이전 이미지가 동작하고 운영 설정과 호환되는지 확인한다. 호환되지 않으면 자동 배포를 중지한다. 쓰기 중단 시점, 백업 복원과 데이터 대조, 이전 버전 재기동 순서를 별도 검증하고 호환 가능한 단계로 변경을 나눈다.
2. 기본 빌드는 `RECOVERY=compatible`로 기존 `current`를 요구한다. 최초 설치에만 **Build with Parameters → BOOTSTRAP**을 선택한다. `current`가 있으면 최초 설치를 거부한다. Jenkins 최초 설치는 `SMOKE_PROJECT`와 `docs-hunter-prod-smoke-token` 없이 실행한다. 설치가 끝나면 등록한 계정으로 `WEB_URL`에 로그인할 수 있다. 이후 일반 배포에서는 `BOOTSTRAP`을 해제한다. **Build with Parameters → SMOKE_TEST**의 기본값은 `false`이며 프로젝트와 토큰 없이 배포할 수 있다. 최초 설치에서는 두 옵션을 모두 선택해도 스모크를 생략한다. 일반 배포에서 스모크를 켜려면 [스모크 전용 계정과 프로젝트 권한](../README.md#운영-compose)을 준비하고 MCP 로그인을 승인한다. 스모크 프로젝트 이름과 발급받은 토큰을 Jenkins에 등록한 후 `SMOKE_TEST`를 선택한다. 기존 Compose 관리 DB는 아래 수동 전환 절차를 따른다.
3. 운영자는 빌드 전에 스모크 외 쓰기를 차단한다. 일반 배포는 대기열이 비거나 렌더링과 정리가 끝날 때까지 기다리지 않는다. 호스트에서 배포 잠금을 잡고 이전 및 신규 이미지를 내려받는다. 앱 이미지로 `DATABASE_URL`에 마이그레이션을 한 번 실행한다. 실패하면 앱 교체 전에 중단한다. 일부 마이그레이션이 반영됐을 수 있어 재시도 전 DB를 점검한다.
4. Jenkins 최초 설치는 Compose가 Codex와 앱의 헬스체크 통과 및 워커 기동을 확인하면 `team` 영역에 첫 계정과 `BOOTSTRAP_PROJECT` 프로젝트를 만들고 읽기·쓰기를 허용한다. 계정과 권한은 한 트랜잭션으로 저장한다. 기존 계정이나 프로젝트가 있으면 같은 자격 증명과 프로젝트 권한이 확인되는 경우에만 재시도에 성공한다. 기존 비밀번호나 권한은 변경하지 않는다. 최초 설치에서는 운영 스모크를 생략한다. 외부 HTTPS 경로와 실제 렌더링은 이 단계에서 확인하지 않는다. 일반 배포는 항상 서비스 상태를 확인한다. `SMOKE_TEST=true`이면 이어서 스모크가 실제 작업 한 건을 접수한다. 8분 안에 ready 전환, 버전 웹 경로 응답과 MCP 원문·HTML 읽기를 확인한다. 호출 비용이 발생하고 테스트 버전은 남는다. 브라우저 로그인과 화면 검증은 CI에서 수행한다.
5. 성공 시에만 `current` 링크를 교체한다. 갱신 또는 스모크 실패 시 이전 Compose, 이미지와 해당 릴리스 설정을 다시 시작하고 스크립트가 실패를 반환한다. 최초 설치 중 서비스 기동이나 계정 생성이 실패하면 앱을 중지한다. 이미 `current`가 있는 이전 설치에 첫 사용자가 없다면 링크를 유지하고 [수동 계정 생성과 권한 부여](../README.md#운영-compose)를 사용한다. DB를 자동으로 되돌리지 않는다. 복구 실패나 강제 중단 시 트래픽을 차단하고 호스트의 `current`와 실제 서비스 다이제스트, DB 상태를 대조한 뒤 복구한다.

## Compose에서 관리하던 PostgreSQL 전환

이전 Compose가 `DATABASE_URL`을 받지 않으면 `compatible`은 마이그레이션 전에 중단된다. 자동 복구 시 이전 앱이 다른 DB에 쓰는 일을 막기 위해 첫 전환은 수동으로 진행한다. 이후에도 일반 배포 중에는 DB 대상을 변경하지 않는다.

1. 배포 잠금을 잡고 쓰기를 차단한다. 대기·렌더링 작업과 미회수 시도가 없으면 이전 Compose로 워커와 앱을 중지한다. 기존 환경 파일과 릴리스를 보관하고 DB를 백업한다.
2. 별도 관리 중인 PostgreSQL로 데이터를 옮길 경우 백업을 복원하고 계정, 문서, 작업 기록을 대조한다. 기존 DB를 그대로 쓸 경우 앱 프로젝트와 독립적으로 관리하고 컨테이너에서 접근 가능한 주소를 확보한다. 기존 DB가 프로젝트에 남아 있는 동안 `--remove-orphans`와 `down -v`를 사용하지 않는다.
3. `production.env`에 새 `DATABASE_URL`을 설정한다. 새 릴리스 디렉터리에서 [수동 전환 절차](#분리된-서비스에서-통합-앱으로-전환)의 3단계에 따라 마이그레이션과 기동, 스모크를 진행한다. 성공 후 `current`를 교체하고 쓰기를 재개한다.
4. 실패하면 쓰기 차단을 유지하고 신규 서비스를 중지한다. 스키마 호환성과 전환 이후의 데이터 차이를 확인하고 이전 환경 파일과 Compose를 함께 복구한다. 기존 DB와 볼륨은 전환 검증이 끝날 때까지 보존한다.

## 문서 볼륨으로 첫 전환

기존 `versions.content`와 `versions.html` 열을 제거하므로 이전 앱으로 자동 복귀할 수 없다. 이전 Compose에 `DOCUMENT_ROOT`가 없으면 `compatible` 배포는 마이그레이션 전에 중단한다.

1. 쓰기를 차단하고 대기열과 미회수 작업이 비면 이전 앱, 워커, Codex를 중지한다. DB를 백업하고 원문과 HTML을 복사할 디스크 공간을 확보한다.
2. 동일한 Compose 프로젝트 이름 `docs-hunter`로 [수동 배포](../README.md#운영-compose)를 진행한다. 앱이 `pnpm migrate`에서 기존 버전을 16건씩 볼륨으로 복사하고 모두 성공한 뒤 본문 열을 제거한다. 복사 실패 시 DB 트랜잭션은 롤백되며 같은 볼륨에 다시 실행할 수 있다.
3. 일반 문서와 작업별 문서의 기존 버전에서 원문과 완료 HTML을 대조한다. 새 업로드와 렌더링을 검증한 뒤 `current`를 갱신하고 쓰기를 재개한다. 이후 DB와 `docs-hunter_documents` 볼륨은 같은 복구 시점으로 백업한다. 운영에서 `down -v`를 사용하지 않는다.
4. 구버전으로 복구하려면 쓰기를 차단한 상태에서 새 서비스를 중지하고 전환 전 DB 백업을 복원한다. 새 볼륨은 검증이 끝날 때까지 보존한다.

## 통합 워커에서 전용 게이트웨이로 전환

- 기존 통합 앱으로 복구할 수 있도록 이전 `CODEX_BIN`과 실행 파일, 기존 Compose와 이미지 다이제스트를 유지한다. 전용 로그인 소유권과 양쪽 CLI의 파일 인증 호환성을 사전 검증한다.
- `compatible`은 마이그레이션 후 이전 통합 앱 또는 별도 워커와 Codex를 순서대로 멈춘다. 이 배포가 해당 DB의 모든 렌더링 워커를 관리해야 한다. 중지 후 `rendering` 작업만 즉시 `queued`로 되돌리고 이전 시도의 정리를 예약한다. 기존 정리 요청도 새 워커가 처리한다. 재실행 시 모델 호출 비용이 추가될 수 있다.
- 재등록 실패 시 이전 릴리스를 다시 실행한다. 새 릴리스 기동 또는 스모크 실패로 복구할 때도 신규 워커와 Codex를 멈춘 후 작업을 재등록한다. 재등록할 수 없으면 임대 만료 복구에 의존하므로 실패 작업을 확인한다. 최초 적용 시 이전 워커로 롤백하면 구버전은 배포 중단 횟수를 재시도 한도에서 제외하지 못한다.
- Codex 준비 확인 후 앱과 워커를 기동한다. 실패 시 신규 워커를 중지하고 Codex를 명시적으로 중단한 뒤 이전 구성을 복원한다. 이전 Compose가 별도 Codex를 포함하면 준비 상태부터 확인한다. 재기동 후 임대 만료와 정리 기록을 확인한다.
- 준비 검사 실패 시 전용 계정의 파일 로그인, 쓰기 권한 및 CLI 버전을 확인한다. 동일한 로그인 디렉터리에 두 실행 환경을 동시에 연결하지 않는다. CPU 2개, 메모리 4 GiB, PID 1024개와 임시 공간 256 MiB는 초기 상한으로 운영 부하에 맞춰 조정한다.

## 분리된 서비스에서 통합 앱으로 전환

이전 릴리스에 `APP_IMAGE`가 없으면 자동 복구가 불가능해 `compatible`은 배포 전에 중단된다.
기존 설치에서 `current`를 지우거나 `bootstrap`으로 우회하지 않는다.
이전 Compose가 API 키를 요구하면 이전 워커를 다시 시작할 수 없다. 이전 키도 다시 주입하지 않는다.

1. 운영자가 점검 시간과 수동 전환·복구 절차를 승인한다. GitHub Actions 또는 Jenkins에 보관한 첫 통합 앱 릴리스의
   `images.env`, `compose.yaml`과 같은 커밋의 `deploy/smoke.mjs`를 새 릴리스 디렉터리에 준비한다.
   복원한 DB와 격리된 로그인으로 이 조합의 마이그레이션, 실제 렌더링과 복구를 먼저 검증한다.
2. 자동 배포를 중지하고 `/srv/docs-hunter/deploy.lock`에 배타 잠금을 잡는다. 스모크 외 트래픽과
   쓰기를 차단하고 진행 중인 작업이 끝나면 기존 Compose로 `stop web auth mcp worker`를 실행한다. DB를 백업하고 복원 지점을 기록한다.
   운영 환경 파일을 위 서버 로그인 설정으로 교체하고 워커 계정으로 로그인 상태를 확인한다.
3. 새 릴리스에서 `docker compose -p docs-hunter -f compose.yaml --env-file /srv/docs-hunter/production.env --env-file images.env`를 공통 명령으로 사용한다.
   `config --quiet`로 점검하고 [수동 배포 순서](../README.md#운영-compose)에 따라
   이미지 다운로드, 기존 DB 연결 확인, 마이그레이션 1회와 앱 기동을 수행한다. 서비스 도메인의 프록시 대상을 8870으로 변경한다. `timeout 480 node --env-file=/srv/docs-hunter/smoke.env smoke.mjs`와
   서비스 다이제스트 확인이 성공한 뒤에만 `current`를 새 디렉터리로 원자적으로 교체하고 트래픽을 연다.
4. 실패하면 트래픽 차단을 유지하고 신규 워커, Codex와 앱을 차례로 중지한다. 서버 로그인 방식의 이전 릴리스는 스키마 호환성을
   확인한 후 이전 Compose와 프록시 설정을 함께 복원한다. API 키 기반 릴리스로는 복귀하지 않는다.
   DB 상태와 부분 반영 여부를 확인한 뒤 운영자 승인하에 필요하면 백업을 복원하고 데이터를 대조한다.
   검증한 첫 통합 앱 릴리스의 설정·로그인 또는 배포 문제를 복구하고 적용된 마이그레이션을 확인한 뒤
   기동과 스모크를 다시 검증한다. 정상 릴리스가 `current`에 기록된 뒤부터 호환성을 확인하고 `compatible`을 사용한다.
