# 같은 Docker 호스트의 Loki에 docs-hunter 로그 전송하기

[Grafana Alloy](compose.yaml)를 운영 호스트에 한 번 직접 설치한다. 수집기는 별도 Compose 프로젝트 `docs-hunter-alloy`로 실행하며 기존 외부 네트워크 `app-services`에서 [Loki 컨테이너](https://github.com/library-gdp/loki-monitoring/blob/main/compose.yaml)에 HTTP로 직접 전송한다. 앱의 Compose 구성과 Jenkins 배포 절차는 그대로 유지한다.

이 구성은 `http://loki:3100/loki/api/v1/push`만 허용한다. `PUSH_USER`, `secrets/push-password`, 별도 프록시와 호스트 포트 공개가 필요 없다. 다른 호스트에서 전송할 때는 [중앙 서버의 HTTPS 프록시 가이드](https://github.com/library-gdp/loki-monitoring/blob/main/ALLOY.md)를 따른다.

## 설치 전 확인

- [작업 로그](../../docs/rendering.md#작업-로그)를 출력하는 앱과 Codex 이미지를 배포한다. `docker logs`로 `app`, `worker`, `codex`의 표준 출력과 표준 오류를 읽을 수 있어야 한다.
- [중앙 Loki 설정](https://github.com/library-gdp/loki-monitoring/blob/main/loki/loki.yaml)은 단일 테넌트다. 같은 네트워크의 컨테이너가 인증 없이 로그를 읽고 쓸 수 있으므로 신뢰하는 서비스만 연결한다. Alloy가 `loki`라는 이름으로 접속할 수 있어야 한다. 호스트의 루프백 주소는 사용하지 않는다.
- **Docker 소켓 접근은 데몬 제어 권한을 준다.** `:ro`여도 API 호출을 조회 전용으로 제한하지 않는다. [Docker 보안 안내](https://docs.docker.com/engine/security/#docker-daemon-attack-surface)를 확인하고 신뢰하는 운영 호스트에서만 실행한다. 소켓 접근이 금지된 호스트에서는 이 구성을 실행하지 않는다. 기존 수집기가 있다면 중복 수집을 피한다.

운영 호스트에서 다음 명령으로 네트워크와 실행 중인 컨테이너를 확인한다. Loki가 목록에 없으면 중앙 서비스의 네트워크 연결부터 확인한다. 로그는 Docker 소켓으로 읽으므로 워커와 Codex의 네트워크는 변경할 필요가 없다.

```sh
docker network inspect app-services --format '{{range .Containers}}{{println .Name}}{{end}}'
docker ps --filter label=com.docker.compose.project=docs-hunter
```

## 최초 설치

저장소 루트에서 운영 계정으로 실행한다. 앱 릴리스 디렉터리 밖에 설치하고 기존 `.env`는 보존한다.

```bash
dest=/srv/docs-hunter/alloy
install -d -m 700 "$dest"
install -m 644 deploy/alloy/{compose.yaml,config.alloy,entrypoint.sh} "$dest/"
install -m 755 deploy/alloy/validate.sh "$dest/"
test -e "$dest/.env" || install -m 600 deploy/alloy/.env.example "$dest/.env"
cd "$dest"
```

[예제](.env.example)를 복사한 `.env`에서 환경과 호스트를 지정한다. 셸에서 내보낸 변수는 `.env`보다 우선하므로 앱 배포용 `COMPOSE_FILE`, `COMPOSE_PROJECT_NAME`과 예전 전송 설정을 적용하지 않도록 주의한다.

| 변수 | 설정 기준 |
|---|---|
| `LOKI_PUSH_URL` | `http://loki:3100/loki/api/v1/push` 고정 |
| `LOG_ENVIRONMENT` | `prod`, `staging` 등 실제 환경 이름 |
| `LOG_PROJECT` | 운영 배포에서 `-p`로 지정한 `docs-hunter`. 컨테이너 검색과 대시보드 라벨에 함께 사용한다. |
| `LOG_HOST` | 호스트마다 다른 고정 이름. 컨테이너를 교체해도 유지한다. |

`service_name`은 실제 Compose 서비스명에서 얻는다. `LOG_SERVICE_NAME`을 따로 지정하지 않는다. 단일 테넌트이므로 테넌트 헤더를 보내지 않는다.

## 기존 HTTPS 설치에서 전환

1. 같은 호스트에 Loki가 있는지 확인한다. 기존 HTTPS 전송을 유지할 경우 [기존 설치 파일](https://github.com/library-gdp/docs-hunter/tree/ef47eeb96e3169acbbfdafde1776c24fa8d557c3/deploy/alloy)을 그대로 사용한다. Jenkins가 이 디렉터리를 갱신하지 않는다.
2. 전환할 경우 기존 설정과 `.env`를 백업하고 위 설치 명령으로 `compose.yaml`, `config.alloy`, `entrypoint.sh`, `validate.sh`를 함께 갱신한다.
3. `.env`에서 `LOG_*` 값을 유지하고 `LOKI_PUSH_URL=http://loki:3100/loki/api/v1/push`로 바꾼 뒤 `PUSH_USER`를 제거한다. 기존 비밀번호 파일은 마운트하지 않는다. Grafana 비밀값은 변경하지 않는다.
4. 아래 명령으로 같은 프로젝트의 Alloy만 재생성한다. `alloy-data` 볼륨을 유지해야 기존 읽기 위치를 이어서 사용한다.

## 검증과 기동

```sh
cd /srv/docs-hunter/alloy
./validate.sh && docker compose up -d --force-recreate alloy
docker compose ps
docker compose logs --tail=100 alloy
```

설정이나 이미지를 바꿀 때도 검증 후 재생성한다. `validate.sh`는 Compose 설정, 전송 주소와 Alloy 구문을 검사한다. 실제 전송과 조회는 아래 과정으로 별도 확인한다.

**기존 설치의 갱신 순서** — 먼저 새 `config.alloy`를 설치하고 위 명령으로 Alloy를 재생성한다. 기존 형식과 새 형식을 모두 허용한다. 이전 수집기는 새 필드를 포함한 행을 버린다. 이어서 일반 앱 배포로 `jobs.failure_reason` 열을 추가하고 앱·워커와 Codex 이미지를 함께 교체한다. Jenkins는 수집기를 갱신하지 않는다.

1. Alloy 로그에 `starting tailing container`가 나타나면 [로그 스킬](../../.agent/skills/docs-hunter-logs/SKILL.md)의 `service.heartbeat` 쿼리로 최근 5분의 `app`, `worker`, `codex` 수집을 확인한다. 기존 작업의 상태를 조회하거나 운영 스모크의 `Submitted job` 뒤 UUID를 사용한다.
2. 로컬 PC에서 `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:16998:127.0.0.1:16998 user@server`로 중앙 서버에 터널을 연다. [Grafana](http://localhost:16998)에 Viewer로 로그인한다. 터널은 조회에만 필요하다.
3. 공용 로그 모니터링에서 최근 15분, 실제 환경, `docs-hunter`, 서비스 All, 해당 호스트를 선택한다. 본문에 UUID를 넣고 접수·선점·배정·실행·결과를 확인한다. Codex 결과 행은 묶음 종료 후에 보인다. loki-mcp에서도 같은 조건으로 조회할 수 있다.

### 로그가 없을 때

- `loki_ready`는 조회 서버의 상태를 나타낸다. 특정 서비스의 `service.heartbeat`가 누락되면 해당 컨테이너의 Docker 로그, 이미지 버전, Compose 프로젝트명과 서비스 라벨을 확인한다. Docker에는 있는데 Loki에 없으면 Alloy의 컨테이너 발견, 허용 목록 버전, 전송 오류를 순서대로 확인한다.
- `render.started`만 보이고 같은 작업의 `render.retry`나 `render.failed`가 Docker에만 있으면 컨테이너에서 `docker compose exec -T alloy grep -nE 'heartbeat|"kind"|"state"|"reason"|MCP_APPROVAL_REQUIRED' /etc/alloy/config.alloy`로 필터를 확인한다. `loki.process "application"`의 허용 목록을 [배포할 버전](config.alloy)과 비교한다. 호스트별 컨테이너 탐색 규칙을 유지하고 설정 갱신 후 검증과 재생성을 거쳐 실제 수집까지 확인한다.
- 문서를 다시 올리지 않고 `get_render_status`에 기존 `jobId`를 보낸다. 앱이 `document.status`에 DB 상태와 저장된 실패 사유를 기록한다. 원래 작업 시각과 조회 시각이 다를 수 있다. Loki 수집이 멈춘 동안에는 앱의 Docker 로그에서 같은 UUID를 찾는다.

## 수집 범위와 복구

- [수집 설정](config.alloy)은 15초 간격으로 컨테이너를 찾는다. 다른 Compose 프로젝트, 일회성 `compose run`, DB와 Alloy 자신은 제외한다. 읽기 위치가 없는 컨테이너는 Docker에 남아 있는 이전 로그도 읽는다. [Docker 수집 동작](https://grafana.com/docs/alloy/latest/reference/components/loki/loki.source.docker/#component-behavior)을 참고한다.
- 공용 Grafana 사용자는 다른 프로젝트의 로그도 볼 수 있다. [로그 함수](../../packages/data/src/log.ts)가 만든 순서와 형식의 JSON만 전송한다. 일반 텍스트, 추가 필드와 미등록 코드가 있는 행은 버린다. 필드, 이벤트 또는 코드가 바뀌면 Alloy 허용 목록과 테스트도 함께 갱신한다.
- 인덱스 라벨은 `environment`, `project`, `service_name`, `host`만 유지한다. `detected_level`은 Loki가 별도로 감지한 메타데이터일 수 있다. `jobId`는 본문에만 있다.
- `no such host`가 나오면 두 컨테이너의 `app-services` 연결과 `loki` 이름을, `connection refused`가 나오면 Loki 기동 상태와 내부 포트 3100을 확인한다. 400이면 라벨과 시각, 413·429이면 요청 크기와 수집 한도를 확인한다. 전송 실패가 길어지면 로그가 유실될 수 있다.
- 수집만 중단하려면 이 디렉터리에서 `docker compose stop alloy`를 실행한다. 이전 설정을 복원하고 재검증 후 기동한다. `down -v`는 읽기 위치까지 지우므로 운영에서 사용하지 않는다.

## 격리된 통합 테스트

신뢰하는 Docker 호스트에서 저장소 루트의 `bash deploy/alloy/test.sh`를 실행한다. Docker Compose와 OpenSSL이 필요하다. 매번 격리된 임시 네트워크를 만들어 테스트용 Alloy와 Loki를 연결한다. 운영 `app-services`와 `.env`는 사용하지 않는다. 비밀번호 없이 전송되는지, 다른 전송 주소가 거부되는지 확인한다. 실제 로그 함수로 작성한 이벤트의 서비스별 조회, 라벨, 작업 ID 검색, 민감 필드와 일회성 컨테이너 제외, 수집기 및 워커 재생성을 검사한다. 종료 시 테스트 프로젝트와 전용 볼륨, 네트워크를 정리한다.
