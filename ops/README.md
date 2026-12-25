# Jenkins 검증과 운영 배포

루트에서 `bash ops/test.sh`로 레지스트리, Docker, 외부 요청을 대체한 오프라인 테스트를 실행한다. 다이제스트 저장, 최초 설치, 미확인 스키마 차단, 마이그레이션 실패 시 갱신 중단, 스모크 실패 시 이전 조합 복구와 실패 반환, 태그 거절, 문서 렌더링 성공과 실패를 검사한다.

`node ops/compose-test.mjs`는 Docker 데몬이나 로그인 없이 Compose CLI로 운영 워커의 마운트·권한과 모의 환경의 격리를 확인한다.

## Jenkins 준비

- Multibranch Declarative Pipeline에서 [Jenkinsfile](../Jenkinsfile)을 사용한다. 신뢰할 수 있는 main 배포 작업만 운영 노드와 게시 자격 증명에 접근하도록 Jenkins 권한을 격리한다. PR의 Jenkinsfile이 이 권한을 얻지 않도록 한다.
- `docs-hunter-ci`는 전용 일회성 Linux 에이전트와 로컬 Docker 데몬을 사용한다. Node 24.20.0, pnpm 10.34.10, Bash, OpenSSL, Compose v2.24.4 이상, Chromium 시스템 라이브러리와 [테스트 포트](../apps/acceptance/README.md)가 필요하다. 운영 비밀은 주입하지 않는다. 잠금 설치 후 타입 검사와 PostgreSQL 17 테스트를 실행하고 네 이미지를 한 번 빌드해 임시 Compose에서 모의 공급자로 Playwright를 실행한다.
- 기본값은 CI까지만 실행한다. 운영 게시에는 CI 노드 환경 변수 `REGISTRY_PREFIX=registry.example.org/team/docs-hunter`, 사용자/암호 자격 증명 `docs-hunter-registry`, 승인 그룹 `docs-hunter-release`가 필요하다. 태그는 커밋 SHA와 빌드 번호를 사용한다. 레지스트리에서 태그 덮어쓰기를 막고 이전 다이제스트를 보존한다.
- 운영 호스트를 전용 Linux 에이전트 `docs-hunter-production`으로 등록한다. Docker, Compose, 읽기 전용 레지스트리 로그인, Node 24, Bash, GNU coreutils, flock이 필요하다. 작업 공간과 분리된 `/srv/docs-hunter`를 운영 계정만 읽고 쓰게 한다. TLS 프록시가 루프백의 웹, 인증, MCP 및 메타데이터 경로를 연결해야 한다.

## 운영 파일과 승인

`/srv/docs-hunter/production.env`에는 URL 안전한 `POSTGRES_PASSWORD`, [서버 Codex 설정](../README.md#운영-compose)의 `CODEX_BIN`, `CODEX_HOME`, `CODEX_UID`, `CODEX_GID` 실제 값, 운영 YAML의 절대 경로 `CONFIG_FILE`을 둔다. YAML의 HTTPS 주소를 설정하고 공급자는 codex로 지정한다. 호스트 환경에서 같은 변수를 덮어쓰지 않는다. 로그인 파일은 Jenkins 작업 공간과 릴리스 보관 대상에서 제외하고 서버에서 전용 계정으로 관리한다.

`/srv/docs-hunter/smoke.env`에는 `SMOKE_MCP_URL`(HTTPS MCP 주소), `SMOKE_PROJECT`(테스트 전용 프로젝트), `SMOKE_TOKEN`(해당 프로젝트 읽기·쓰기 전용 계정의 MCP 토큰)을 둔다. 두 파일 권한은 0600이다. 최초 설치 시 서버가 시작되면 [계정과 권한을 준비](../README.md)하고 MCP 로그인을 승인해 15분 안에 완성된 파일을 원자적으로 이동한다. 이후 배포 전에는 토큰 만료 여부도 확인한다.

1. 별도 격리 환경에서 [실제 공급자 검증](../docs/tech-stack.md)을 끝낸다. 운영 DB 백업을 복원한 환경에서 새 스키마에 이전 이미지가 동작하고 운영 설정과 호환되는지 확인한다. 호환되지 않으면 자동 배포를 중지한다. 쓰기 중단 시점, 백업 복원과 데이터 대조, 이전 버전 재기동 순서를 별도 검증하고 호환 가능한 단계로 변경을 나눈다.
2. main에서 `DEPLOY=true`와 `RECOVERY=compatible`을 선택한다. 이전 릴리스가 없는 최초 설치만 `bootstrap`을 사용한다. 승인자가 커밋과 검증 결과를 확인하면 동일한 이미지 네 개를 게시하고 Jenkins에 `images.env`와 Compose 파일을 보관한다.
3. 호스트에서 배포 잠금을 잡고 이전 및 신규 이미지를 내려받는다. 고정 프로젝트 `docs-hunter`의 DB 볼륨을 유지한다. 마이그레이션은 한 번 호출한다. 실패하면 앱 교체 전에 중단한다. 일부 마이그레이션이 반영됐을 수 있어 재시도 전 DB를 점검한다.
4. 서비스 상태 확인 후 스모크가 실제 작업 한 건을 접수한다. 8분 안에 ready 전환, 버전 웹 경로 응답과 MCP 원문·HTML 읽기를 확인한다. 호출 비용이 발생하고 테스트 버전은 남는다. 브라우저 로그인과 화면 검증은 CI에서 수행한다.
5. 성공 시에만 `current` 링크를 교체한다. 갱신 또는 스모크 실패 시 이전 Compose와 이미지 조합을 다시 시작하고 빌드를 실패 처리한다. 최초 설치 실패 시 앱을 중지한다. DB를 자동으로 되돌리지 않는다. 복구 실패나 강제 중단 시 트래픽을 차단하고 호스트의 `current`와 실제 서비스 다이제스트, DB 상태를 대조한 뒤 복구한다.

## 기존 API 키 방식에서 서버 로그인으로 전환

이전 Compose가 API 키를 요구하면 새 운영 환경 파일로 이전 워커를 다시 시작할 수 없다.
`compatible`은 이미지 다운로드와 마이그레이션 전에 중단된다. 기존 설치에서
`current`를 지우거나 `bootstrap`으로 우회하지 않는다. 이전 키도 다시 주입하지 않는다.

1. 운영자가 점검 시간과 수동 전환·복구 절차를 승인한다. Jenkins에 보관한 첫 서버 CLI 릴리스의
   `images.env`, `compose.yaml`과 같은 커밋의 `ops/smoke.mjs`를 새 릴리스 디렉터리에 준비한다.
   복원한 DB와 격리된 로그인으로 이 조합의 마이그레이션, 실제 렌더링과 복구를 먼저 검증한다.
2. 자동 배포를 중지하고 `/srv/docs-hunter/deploy.lock`에 배타 잠금을 잡는다. 스모크 외 트래픽과
   쓰기를 차단하고 진행 중인 작업이 끝나면 기존 앱을 중지한다. DB를 백업하고 복원 지점을 기록한다.
   운영 환경 파일을 위 서버 로그인 설정으로 교체하고 워커 계정으로 로그인 상태를 확인한다.
3. 새 릴리스에서 `docker compose -p docs-hunter -f compose.yaml --env-file /srv/docs-hunter/production.env --env-file images.env`를 공통 명령으로 사용한다.
   `config --quiet`로 점검하고 [수동 배포 순서](../README.md#운영-compose)에 따라 기존 DB 볼륨을 유지하며
   이미지 다운로드, DB 확인, 마이그레이션 1회와 앱 기동을 수행한다. `timeout 480 node --env-file=/srv/docs-hunter/smoke.env smoke.mjs`와
   서비스 다이제스트 확인이 성공한 뒤에만 `current`를 새 디렉터리로 원자적으로 교체하고 트래픽을 연다.
4. 실패하면 트래픽 차단을 유지하고 새 앱을 중지한다. 이전 키 기반 릴리스로 자동 복귀하지 않는다.
   DB 상태와 부분 반영 여부를 확인한 뒤 운영자 승인하에 필요하면 백업을 복원하고 데이터를 대조한다.
   검증한 첫 서버 CLI 릴리스의 설정·로그인 또는 배포 문제를 복구하고 적용된 마이그레이션을 확인한 뒤
   기동과 스모크를 다시 검증한다. 정상 릴리스가 `current`에 기록된 뒤부터 호환성을 확인하고 `compatible`을 사용한다.
