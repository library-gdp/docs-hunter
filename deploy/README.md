# GitHub Actions CI와 Jenkins 운영 배포

Linux에서 저장소 루트로 이동해 `pnpm install --frozen-lockfile`로 의존성을 설치한 뒤 `bash deploy/test.sh`로 레지스트리, Docker, SSH와 외부 요청을 대체한 오프라인 테스트를 실행한다. 공개·비공개 저장소 조회, 부분 게시, 다이제스트 고정, 잠금, 실패 조합 차단, 수동 재배포, 최초 설치, 볼륨 이관, 마이그레이션, 스모크와 복구를 검사한다.

`node deploy/compose-test.mjs`는 Docker 데몬이나 로그인 없이 Compose CLI로 포트와 운영 앱의 마운트·권한과 모의 환경의 격리를 확인한다.

## GitHub Actions 준비

1. Docker Hub에 `<namespace>/docs-hunter-app`과 `<namespace>/docs-hunter-codex` 저장소를 준비한다. 두 저장소 모두 `latest`와 `-SNAPSHOT`으로 끝나는 태그는 덮어쓰기를 허용하고 나머지 버전 태그는 보호한다. 복구에 필요한 다이제스트를 보존한다. 기본 러너는 Linux amd64 이미지를 빌드하므로 운영 호스트 아키텍처를 확인한다.
2. GitHub 저장소 **Settings → Environments**에서 `docker-hub` 환경을 만든다. **Deployment branches and tags**에서 브랜치 `main`만 허용한다. 아래 값을 이 환경의 Variables와 Secrets에 등록한다.

| 구분 | 이름 | 설정값 |
| --- | --- | --- |
| Variable | `CONTAINER_REPOSITORY` | 필수. `<namespace>/docs-hunter` 형식. 사용자 또는 조직 이름을 사용하고 레지스트리 주소와 `-app`, `-codex` 접미사는 생략한다. |
| Variable | `CONTAINER_REGISTRY` | 선택. 생략하면 `docker.io` |
| Secret | `REGISTRY_USER` | Docker Hub 토큰을 발급한 사용자명 |
| Secret | `REGISTRY_PASSWORD` | 위 두 저장소에 게시 가능한 Docker Hub Personal Access Token (Read & Write) |

3. GitHub Actions의 `GITHUB_TOKEN`이 `contents: write` 권한으로 `main`에 버전 커밋을 푸시할 수 있어야 한다. 저장소 정책으로 푸시가 거절되면 이미지 게시 전에 중단한다.
4. [CI 워크플로](../.github/workflows/ci.yml)가 기본 브랜치에 반영된 후 **Actions → CI → Run workflow**에서 `main`을 선택하고 `version`에 새 버전을 입력한다. push나 PR로 실행되지 않는다. GitHub에 Jenkins 접속 정보, 운영 SSH 키, DB 암호나 Codex 자격 증명을 등록하지 않는다.
5. [Jenkins](#jenkins-준비)를 설정하면 두 이미지의 `latest` 게시 후 다음 폴링부터 [자동 배포](#운영-배포-절차) 대상이 된다. Jenkins는 GitHub Actions 실행 결과와 산출물을 조회하지 않는다. 두 이미지 게시 후 산출물 업로드만 실패해도 배포할 수 있다.

### 버전 입력과 재시도

- `1.2.3` 또는 `1.2.3-rc.1`처럼 128자 이내의 SemVer를 입력한다. `v` 접두사와 `+빌드정보`는 허용하지 않는다. `latest`는 직접 입력할 수 없다.
- 일반 버전은 `main`의 루트 `package.json` 이력에 있거나 앱·Codex 저장소 중 한 곳이라도 태그가 있으면 빌드 전에 거부한다. `1.2.3-rc.1`, `1.2.3-snapshot`, `1.2.3-SNAPSHOT.1`도 일반 버전으로 처리한다.
- 대문자 `-SNAPSHOT`으로 끝나는 버전(예: `1.2.44-SNAPSHOT`)은 재빌드할 수 있다. 같은 버전 태그를 덮어쓰고 `latest`를 그대로 둔다. 매 실행의 다이제스트는 GitHub Actions 산출물에 남는다.
- 두 경우 모두 검증을 통과하면 루트와 각 워크스페이스의 `package.json` 변경을 `main`에 커밋한다. 변경이 없으면 빈 커밋을 만들지 않는다. **Re-run jobs**는 같은 입력으로 실행 시점의 `main`을 다시 빌드한다. 일반 버전이 이미 커밋됐거나 한쪽이라도 게시됐다면 새 버전으로 **Run workflow**를 실행한다.
- 스냅샷 커밋으로 `main`이 바뀌면 기존 `latest`의 커밋과 달라져 Jenkins 배포가 차단된다. 운영 중인 서비스는 그대로 유지된다. 다음 배포 전에 새 일반 버전으로 CI를 실행한다.

## Jenkins 준비

### 1. 플러그인과 Agent 준비

- Controller에 Pipeline, Git, Docker Pipeline, Credentials Binding, Folders와 [Folder Properties Plugin](https://plugins.jenkins.io/folder-properties/)을 설치한다. Folder Properties는 **Expose these properties at build start** 옵션을 지원하는 버전을 사용한다.
- 운영 애플리케이션을 실행할 Linux Agent 한 대에만 `docker-host` 라벨을 지정한다. Agent 계정에 Git과 로컬 Docker Engine 25 이상, 소켓 접근 권한을 준비한다. Controller에는 Docker가 필요 없다.
- `node:24.20.0-bookworm` 컨테이너에서 운영 SSH와 배포 시 npm 레지스트리에 접근할 수 있어야 한다. Docker 소켓은 컨테이너에 마운트하지 않는다. 스케줄은 Jenkins 기본 cron을 사용한다. 외부에서 접근할 Jenkins 주소, 웹훅 및 별도 감시 서비스는 필요 없다.

### 2. Folder 생성과 환경 변수 등록

Jenkins 대시보드에서 **New Item → Folder**를 선택해 `docs-hunter`를 만든다. 운영 자격 증명을 사용하므로 이 폴더에는 신뢰하는 배포 작업만 두고 폴더 설정과 작업 생성·수정 권한을 제한한다.

`docs-hunter`의 **Configure → Folder Properties**에서 다음 값을 추가한다.

| 이름 | 값 |
| --- | --- |
| `CONTAINER_REPOSITORY` | GitHub Actions와 같은 `<namespace>/docs-hunter` 값. 접미사와 태그는 생략한다. |
| `CONTAINER_REGISTRY` | 폴링은 Docker Hub 전용이다. 생략하거나 `docker.io`로 설정한다. 다른 레지스트리는 수동 배포만 지원한다. |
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

**Expose these properties at build start**를 활성화하고 저장한다. 기존 CI용 `DOCKER_GID`와 게시용 `gdp-docker-common-credentials`는 이 Pipeline에서 사용하지 않는다.

### 3. 운영 호스트의 레지스트리 접근

운영 호스트의 **SSH 배포 계정**이 두 저장소에서 이미지를 내려받을 수 있도록 준비한다. 호스트에서 `auth.docker.io`와 `registry-1.docker.io`에 HTTPS로 연결할 수 있어야 한다. 공개 저장소는 로그인 없이 조회할 수 있다. 비공개 저장소는 두 저장소를 읽을 수 있는 Docker Hub 사용자명과 읽기 전용 Personal Access Token을 사용한다. 기존 로그인이 있으면 그대로 사용한다. 새로 로그인하려면 배포 계정의 터미널에서 다음 명령을 실행하고 암호 입력란에 토큰을 넣는다.

```bash
docker login --username your-docker-id  # your-docker-id를 실제 사용자명으로 교체
```

[조회 스크립트](docker-hub.mjs)는 `$DOCKER_CONFIG/config.json`(기본 `~/.docker/config.json`)의 Docker Hub `auths` 또는 [Docker 자격 증명 도우미](https://docs.docker.com/reference/cli/docker/login/#credential-helpers)(`credHelpers`, `credsStore`)에서 사용자명과 토큰을 읽는다. 설정 파일은 배포 계정만 읽을 수 있게 하고 도우미는 비대화형 SSH 세션에서도 실행할 수 있게 한다. 기기 인증으로 받은 identity token은 지원하지 않으므로 사용자명과 읽기 전용 토큰으로 로그인한다. 레지스트리 자격 증명을 Jenkins에 추가하거나 CI 게시용 토큰을 복사하지 않는다.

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

1. `docs-hunter` 폴더 안에서 **New Item**을 열고 이름을 `CD`로 입력한 뒤 **Pipeline**을 선택한다. 기존 `docs-hunter/CI` 작업을 전환해도 된다. Jenkinsfile이 기본 타이머를 등록하므로 별도의 트리거를 설정하지 않는다.
2. **Pipeline → Definition**을 **Pipeline script from SCM**으로 지정한다. **SCM**은 **Git**, **Repository URL**은 `https://github.com/library-gdp/docs-hunter.git`으로 설정한다. 인증이 필요하면 별도의 Git 읽기 자격 증명을 선택한다.
3. **Branches to build → Branch Specifier**에는 `*/main` 하나만 두고 **Script Path**를 `Jenkinsfile`로 지정해 저장한다. 이 작업의 SCM 설정에서 빌드 대상을 제한하며 PR이나 브랜치별 작업은 생성하지 않는다.
4. **첫 수동 실행도 배포를 시도한다.** 운영 준비를 마치고 실행 권한을 제한한 뒤 새 Jenkinsfile로 한 번 실행해 파라미터와 타이머를 등록한다. 최초 설치에서 `BOOTSTRAP`이 아직 안 보이면 첫 실행은 `current`가 없어 중단된다. 이후 **Build with Parameters**에서 선택한다. 이미 운영 중인 작업은 첫 실행부터 수동 재배포가 가능하다.
5. 작업 설정에서 매분 실행 여부를 확인한다. Jenkins의 [cron 파서](https://github.com/jenkinsci/jenkins/blob/master/core/src/main/java/hudson/scheduler/BaseParser.java#L93-L113)는 `H/1 * * * *`만 있으면 한 시간에 한 번 실행한다. Jenkinsfile은 같은 트리거에 `* * * * *`를 한 줄 더 지정한다. [두 줄 중 하나라도 일치하면](https://github.com/jenkinsci/jenkins/blob/master/core/src/main/java/hudson/scheduler/CronTabList.java#L48-L57) 그 분에 한 번 실행한다. 최근 빌드 240건을 보관하고 동시 실행은 차단한다.

## 운영 배포 절차

운영 호스트에는 Docker, Compose, Node 24, Bash 4 이상, GNU coreutils, tar, flock이 필요하다. 작업 공간과 분리된 `/srv/docs-hunter`를 운영 계정만 읽고 쓰게 한다. TLS 프록시는 서비스 도메인의 Host와 경로를 유지해 `127.0.0.1:8870`으로 전달한다. 기존 PostgreSQL의 백업과 가용성은 배포와 별도로 관리한다.

### 매분 실행되는 자동 배포

1. Jenkins가 `main`을 체크아웃하고 SSH 키와 호스트 키 파일만 사용해 운영 호스트에 접속한다. 타이머에서는 `BOOTSTRAP`, `MIGRATE_DOCUMENT_VOLUME`, `SMOKE_TEST`를 모두 `false`로 고정한다.
2. 호스트가 `deploy.lock`을 잡고 `current/images.env`와 두 저장소의 `latest`를 비교한다. [Registry API](https://distribution.github.io/distribution/spec/api/#pulling-an-image)의 manifest `HEAD` 응답에서 `Docker-Content-Digest`를 읽는다. 같거나 한쪽만 바뀌었으면 정상 종료한다. 이미지 다운로드, 의존성 설치, DB 자격 증명 로드, 릴리스 생성, 마이그레이션, 재기동과 스모크를 모두 생략한다.
3. 두 다이제스트가 모두 바뀌고 이전에 실패한 조합이 아니면 호스트에 없는 이미지만 다이제스트로 받는다. [라벨 검사](pull-latest.sh)에서 버전·커밋 SHA·CI 실행 ID·시도 번호가 모두 일치하고 커밋이 체크아웃한 `origin/main`과 같아야 한다. 대문자 `-SNAPSHOT`으로 끝나는 버전은 거절한다.
4. 검사에 통과해야 Jenkins가 설정 생성에 필요한 의존성을 설치하고 DB 자격 증명을 읽어 두 번째 SSH로 배포한다. 잠금 안에서 `current`가 교체됐거나 일시 중지됐으면 중단한다. 조회한 다이제스트로 다시 검증하고 배포하므로 그사이 `latest`가 이동해도 대상이 바뀌지 않는다. 서비스 준비 확인 후에만 `current`를 교체한다.

### 자동 배포 중지와 수동 재배포

점검, 비호환 스키마 변경이나 수동 전환에 앞서 운영 호스트의 배포 계정으로 아래 명령을 실행한다.

```bash
touch /srv/docs-hunter/auto-deploy.paused
```

타이머는 계속 실행되지만 조회와 자동 배포를 건너뛴다. 이미 시작된 배포는 취소되지 않으므로 진행 중인 빌드의 종료를 확인한다. 작업을 마치고 다음 폴링부터 재개할 때는 아래 명령을 실행한다.

```bash
rm /srv/docs-hunter/auto-deploy.paused
```

**Jenkins → docs-hunter/CD → Build with Parameters**에서 일반 재배포는 세 옵션을 모두 해제한다. 수동 실행은 일시 중지, 변경 여부, 이전 실패 기록에 관계없이 두 `latest`를 다시 받아 같은 라벨 검사를 거친다. 같은 조합을 다시 시도하려면 두 태그와 `origin/main`이 여전히 그 빌드를 가리키는지 확인한다. 이미 태그가 이동했다면 각 릴리스의 `images.env`와 보관된 설정을 기준으로 복구한다. 운영 스모크는 수동 실행에서 `SMOKE_TEST`를 선택해야 실행한다.

### 조회 오류와 배포 실패

| 현상 | 확인할 내용 |
| --- | --- |
| 변경 없음 또는 한쪽만 변경 | 정상 종료한다. 한쪽만 오래 유지되면 CI의 두 게시 기록을 확인하고, 게시가 중단됐다면 새 일반 버전으로 CI를 실행한다. |
| `UNSTABLE` | 조회 또는 배포 전 검증 실패다. SSH, 잠금, 네트워크, 읽기 권한(401·403), 요청 제한(429), 다이제스트와 라벨, `current`의 이전 Compose 호환성을 확인한다. 실패 기록을 남기지 않고 다음 폴링에서 다시 확인한다. `main`이 앞서 있으면 새 일반 버전이 필요하다. |
| 배포 단계 `FAILURE` | 릴리스 준비, 마이그레이션과 서비스 복구 로그를 확인한다. 자동 배포를 멈추고 DB 상태, `current`와 실제 서비스 다이제스트를 대조한다. DB는 자동 복원되지 않는다. |
| `previously failed pair` | 일반 배포의 릴리스 생성 직전에 호스트에 `failed.<앱 다이제스트>_<Codex 다이제스트>` 파일을 만든다. 실패나 강제 종료 후 같은 조합은 건너뛴다. 원인 해결 후 수동 재배포에 성공하면 해당 파일을 지운다. 다른 조합은 기존 실패 파일과 관계없이 자동 배포할 수 있다. |

### 운영 파일과 사전 준비

[서버 Codex 로그인](../README.md#운영-compose)은 운영 호스트의 전용 계정으로 유지한다. Jenkins는 [기본 YAML](../docs-hunter.yaml)의 `auth.web`만 `WEB_URL`로 교체한다. OAuth 발급자는 이 주소를 그대로 사용하고 MCP와 스모크 검사는 여기에 `/mcp`를 붙인다. 기존 `AUTH_ISSUER`, `MCP_URL`, `SMOKE_MCP_URL`은 사용하지 않으므로 Folder Properties에서 삭제해도 된다. 각 릴리스에 이 YAML과 Codex 경로·UID·GID가 담긴 `production.env`를 저장한다. YAML은 컨테이너 사용자가 읽을 수 있도록 0644로 두며 상위 릴리스 디렉터리는 0700이다. DB 접속 문자열과 스모크 토큰은 파일에 기록하지 않는다.

기존 설치에서 처음 전환할 때는 이전 릴리스 복구용으로 호스트의 공용 `production.env`와 지정된 YAML을 유지한다. 전환 후에는 Jenkins 설정을 변경하고 다시 빌드한다. Jenkins는 공용 `smoke.env`를 읽지 않는다. Jenkins를 거치지 않는 수동 배포는 기존처럼 루트의 `production.env`(DB 접속 문자열과 `CONFIG_FILE` 포함)와 `smoke.env`(주소, 프로젝트, 토큰)를 사용한다. 두 파일은 0600으로 관리한다.

1. main 반영 전에 별도 격리 환경에서 [실제 공급자 검증](../docs/tech-stack.md)을 끝낸다. 운영 DB 백업을 복원한 환경에서 새 스키마에 이전 이미지가 동작하고 운영 설정과 호환되는지 확인한다. 호환되지 않으면 자동 배포를 중지한다. 쓰기 중단 시점, 백업 복원과 데이터 대조, 이전 버전 재기동 순서를 별도 검증하고 호환 가능한 단계로 변경을 나눈다.
2. 기본 빌드는 `RECOVERY=compatible`로 기존 `current`를 요구한다. 최초 설치에만 **Build with Parameters → BOOTSTRAP**을 선택한다. `current`가 있으면 최초 설치를 거부한다. Jenkins 최초 설치는 `SMOKE_PROJECT`와 `docs-hunter-prod-smoke-token` 없이 실행한다. 설치가 끝나면 등록한 계정으로 `WEB_URL`에 로그인할 수 있다. 이후 일반 배포에서는 `BOOTSTRAP`을 해제한다. **Build with Parameters → SMOKE_TEST**의 기본값은 `false`이며 프로젝트와 토큰 없이 배포할 수 있다. 최초 설치에서는 두 옵션을 모두 선택해도 스모크를 생략한다. 일반 배포에서 스모크를 켜려면 [스모크 전용 계정과 프로젝트 권한](../README.md#운영-compose)을 준비하고 MCP 로그인을 승인한다. 스모크 프로젝트 이름과 발급받은 토큰을 Jenkins에 등록한 후 `SMOKE_TEST`를 선택한다. 기존 Compose 관리 DB는 아래 수동 전환 절차를 따른다.
3. 기존 릴리스에 `DOCUMENT_ROOT`가 없으면 아래 [문서 볼륨으로 첫 전환](#문서-볼륨으로-첫-전환)을 따른다. 쓰기 차단이 필요한 변경은 CI 실행 전에 [자동 배포를 중지](#자동-배포-중지와-수동-재배포)하고 스모크 외 쓰기를 막은 뒤 수동으로 배포한다. 일반 배포는 대기열이 비거나 렌더링과 정리가 끝날 때까지 기다리지 않는다. 호스트에서 배포 잠금을 잡고 이전 및 신규 이미지를 내려받는다. 앱 이미지로 `DATABASE_URL`에 마이그레이션을 한 번 실행한다. 실패하면 앱 교체 전에 중단한다. 일부 마이그레이션이 반영됐을 수 있어 재시도 전 DB를 점검한다.
4. Jenkins 최초 설치는 Compose가 Codex와 앱의 헬스체크 통과 및 워커 기동을 확인하면 `team` 영역에 첫 계정과 `BOOTSTRAP_PROJECT` 프로젝트를 만들고 읽기·쓰기를 허용한다. 계정과 권한은 한 트랜잭션으로 저장한다. 기존 계정이나 프로젝트가 있으면 같은 자격 증명과 프로젝트 권한이 확인되는 경우에만 재시도에 성공한다. 기존 비밀번호나 권한은 변경하지 않는다. 최초 설치에서는 운영 스모크를 생략한다. 외부 HTTPS 경로와 실제 렌더링은 이 단계에서 확인하지 않는다. 일반 배포는 항상 서비스 상태를 확인한다. `SMOKE_TEST=true`이면 이어서 스모크가 실제 작업 한 건을 접수한다. 8분 안에 ready 전환, 버전 웹 경로 응답과 MCP 원문·HTML 읽기를 확인한다. 호출 비용이 발생하고 테스트 버전은 남는다. 브라우저 로그인과 화면 검증은 CI에서 수행한다.
5. 성공 시에만 `current` 링크를 교체한다. 일반 배포에서 갱신 또는 스모크 실패 시 이전 Compose, 이미지와 해당 릴리스 설정을 다시 시작하고 스크립트가 실패를 반환한다. 최초 설치 중 서비스 기동이나 계정 생성이 실패하면 앱을 중지한다. 이미 `current`가 있는 이전 설치에 첫 사용자가 없다면 링크를 유지하고 [수동 계정 생성과 권한 부여](../README.md#운영-compose)를 사용한다. DB를 자동으로 되돌리지 않는다. 복구 실패나 강제 중단 시 트래픽을 차단하고 호스트의 `current`와 실제 서비스 다이제스트, DB 상태를 대조한 뒤 복구한다.

## Compose에서 관리하던 PostgreSQL 전환

이전 Compose가 `DATABASE_URL`을 받지 않으면 `compatible`은 마이그레이션 전에 중단된다. 자동 복구 시 이전 앱이 다른 DB에 쓰는 일을 막기 위해 첫 전환은 수동으로 진행한다. 이후에도 일반 배포 중에는 DB 대상을 변경하지 않는다.

1. 배포 잠금을 잡고 쓰기를 차단한다. 대기·렌더링 작업과 미회수 시도가 없으면 이전 Compose로 워커와 앱을 중지한다. 기존 환경 파일과 릴리스를 보관하고 DB를 백업한다.
2. 별도 관리 중인 PostgreSQL로 데이터를 옮길 경우 백업을 복원하고 계정, 문서, 작업 기록을 대조한다. 기존 DB를 그대로 쓸 경우 앱 프로젝트와 독립적으로 관리하고 컨테이너에서 접근 가능한 주소를 확보한다. 기존 DB가 프로젝트에 남아 있는 동안 `--remove-orphans`와 `down -v`를 사용하지 않는다.
3. `production.env`에 새 `DATABASE_URL`을 설정한다. 새 릴리스 디렉터리에서 [수동 전환 절차](#분리된-서비스에서-통합-앱으로-전환)의 3단계에 따라 마이그레이션과 기동, 스모크를 진행한다. 성공 후 `current`를 교체하고 쓰기를 재개한다.
4. 실패하면 쓰기 차단을 유지하고 신규 서비스를 중지한다. 스키마 호환성과 전환 이후의 데이터 차이를 확인하고 이전 환경 파일과 Compose를 함께 복구한다. 기존 DB와 볼륨은 전환 검증이 끝날 때까지 보존한다.

## 문서 볼륨으로 첫 전환

이전 `current/compose.yaml`이 외부 DB와 앱 이미지(`DATABASE_URL`, `APP_IMAGE`)를 사용하면서 `DOCUMENT_ROOT`가 없을 때만 대상이다. 일반 배포는 이 상태에서 중단한다. 기존 본문 열을 삭제하므로 작업 시간과 복구 계획을 먼저 정한다.

### Jenkins 실행

1. [자동 배포를 중지](#자동-배포-중지와-수동-재배포)하고 변경된 `main`으로 GitHub Actions CI를 실행해 두 이미지를 게시한다. Jenkins DB 계정에는 마이그레이션 권한이 필요하다. 이 옵션은 DB 백업을 생성하지 않는다.
2. 스모크 외 쓰기를 차단하고 모든 업로더와 다른 워커의 쓰기가 멈췄는지 확인한다. 현재 앱은 실행 상태로 두고 대기·렌더링·정리 작업이 끝나기를 기다린다. 이 옵션은 점검 모드나 프록시 차단을 설정하지 않는다.
3. **Build with Parameters**에서 `BOOTSTRAP=false`, `MIGRATE_DOCUMENT_VOLUME=true`를 선택한다. `SMOKE_TEST`는 선택 사항이다. 최초 설치와 이관은 함께 실행할 수 없다. 새 체크박스가 보이지 않으면 Jenkins 작업이 갱신된 Jenkinsfile의 파라미터 정의를 읽었는지 확인한다. 일반 빌드도 배포를 시도하므로 주의한다.
4. [전환 스크립트](volume.sh)가 배포 잠금 아래에서 현재 앱과 Jenkins의 DB 주소를 대조한다. [사전 검사](../packages/data/src/volume-check.mjs)는 이전 마이그레이션 이력, 대기열, 본문 크기와 볼륨 여유 공간을 확인한다.
5. 기존 서비스를 중지하고 작업 상태와 볼륨 여유 공간을 다시 확인한 뒤, 모든 문서 버전의 경로와 내용으로 SHA-256을 계산한다.
6. `pnpm migrate`가 원문과 HTML을 16건씩 복사한 뒤 `versions.content`, `versions.html` 열을 제거한다. 모든 버전의 경로와 내용을 기준으로 이관 전 DB와 이관 후 파일의 SHA-256을 대조한다. 일치하면 Codex, 앱과 워커를 기동한다. 준비 확인과 선택한 스모크가 성공해야 `current`를 갱신한다.
7. 기존 일반 문서와 작업별 문서의 원문·HTML, 신규 렌더링을 확인하고 쓰기를 재개한다. 이후 빌드에서는 **MIGRATE_DOCUMENT_VOLUME을 해제**하고 자동 배포를 재개한다. 운영 DB와 `docs-hunter_documents` 볼륨은 같은 복구 시점으로 백업한다. 운영에서 `down -v`를 사용하지 않는다.

### 전환 실패와 복구

- 중지 전 검사에서 실패하면 이전 서비스를 유지한다. 중지 후 마이그레이션 호출 전에 실패하면 이전 릴리스 기동을 시도한다.
- 마이그레이션 호출 이후 실패하면 신규 서비스가 기동 중인 경우 중지를 시도하고 `current`를 유지한다. 이전 앱이 삭제된 열을 요구하므로 자동으로 재기동하거나 DB를 덮어쓰지 않는다. 중단·실패 시 트래픽 차단을 유지하고 실행 중인 컨테이너, 로그의 후보 릴리스 경로, `data_migrations`와 본문 열 상태를 대조한다.
- 구버전으로 복구하려면 모든 쓰기를 멈춘 채 신규 서비스를 중지하고 별도로 보관한 이관 전 백업을 격리된 빈 DB에 복원해 문서·계정·작업을 확인한다. 전환 이후 변경분을 대조하고 승인된 복구 계획에 따라 운영 DB를 복원한 뒤 기존 `current`의 이미지와 설정으로 재기동한다. 새 볼륨은 검증이 끝날 때까지 보존한다.

수동 전환 시에도 쓰기를 차단하고 기존 서비스를 중지한 뒤 동일한 Compose 프로젝트 이름 `docs-hunter`로 [수동 배포](../README.md#운영-compose)를 진행한다. 이관 결과와 서비스 확인 후에만 `current`를 교체한다.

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

1. 운영자가 점검 시간과 수동 전환·복구 절차를 승인한다. GitHub Actions에 보관한 첫 통합 앱 릴리스의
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
