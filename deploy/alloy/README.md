# docs-hunter 로그를 Loki로 전송하기

운영 호스트마다 [Grafana Alloy 하나](compose.yaml)를 별도 Compose 프로젝트 `docs-hunter-alloy`로 실행한다. [중앙 서버 가이드](https://github.com/library-gdp/loki-monitoring/blob/main/ALLOY.md)의 Docker 수집 방식과 수집 전용 HTTPS 프록시를 사용한다. 중앙 서비스 재배포, 애플리케이션 네트워크 연결, 외부 포트 공개는 필요 없다. 앱을 교체하거나 이전 릴리스로 복구할 때도 Alloy와 읽기 위치 볼륨은 유지한다.

## 설치 전 확인

- [작업 로그](../../docs/rendering.md#작업-로그)를 출력하는 앱과 Codex 이미지를 배포한다. 운영 호스트에서 `docker ps --filter label=com.docker.compose.project=docs-hunter`로 `app`, `worker`, `codex`를 확인한다. `docker logs`로 표준 출력과 표준 오류를 읽을 수 있어야 한다.
- **Docker 소켓 접근은 데몬 제어 권한을 준다.** `:ro`여도 API 호출을 조회 전용으로 제한하지 않는다. [Docker 보안 안내](https://docs.docker.com/engine/security/#docker-daemon-attack-surface)를 확인하고 신뢰하는 운영 호스트에서만 실행한다. 소켓 접근이 금지된 호스트에서는 이 구성을 실행하지 않는다. 기존 수집기가 있다면 중복 수집을 피한다.
- 프록시 도메인의 DNS, HTTPS 인증서와 호스트 시각을 확인한다. 운영자가 발급한 전체 push 주소와 수집 전용 Basic 인증 계정, 비밀번호 파일을 준비한다. Grafana 관리자 정보, DB 자격 증명, Codex 로그인 디렉터리는 사용하지 않는다.

## 최초 설치

저장소 루트에서 운영 계정으로 실행하는 예다. 릴리스 디렉터리 밖에 다음 파일만 설치한다. `.env`와 비밀번호는 기존 값을 덮어쓰지 않도록 최초 한 번만 만든다.

```bash
dest=/srv/docs-hunter/alloy
install -d -m 700 "$dest" "$dest/secrets"
install -m 644 deploy/alloy/{compose.yaml,config.alloy,entrypoint.sh} "$dest/"
install -m 755 deploy/alloy/validate.sh "$dest/"
test -e "$dest/.env" || install -m 600 deploy/alloy/.env.example "$dest/.env"
test -e "$dest/secrets/push-password" || install -m 600 /path/to/push-password "$dest/secrets/push-password"
cd "$dest"
```

`/path/to/push-password`는 비밀 저장소가 제공한 한 줄짜리 파일 경로로 바꾼다. [예제](.env.example)를 복사한 `.env`를 수정한다. 셸에서 내보낸 변수는 `.env`보다 우선하므로 앱 배포용 `COMPOSE_FILE`, `COMPOSE_PROJECT_NAME`과 예전 전송 설정을 적용하지 않도록 주의한다.

| 변수 | 설정 기준 |
|---|---|
| `LOKI_PUSH_URL` | `https://호스트[:포트]/loki/api/v1/push` 전체 주소. 끝의 슬래시와 쿼리 문자열은 제외한다. |
| `PUSH_USER` | 프록시 수집 전용 사용자명. 비밀번호는 Compose secret으로만 전달한다. |
| `LOG_ENVIRONMENT` | `prod`, `staging` 등 실제 환경 이름 |
| `LOG_PROJECT` | 운영 배포에서 `-p`로 지정한 `docs-hunter`. 컨테이너 검색과 대시보드 라벨에 함께 사용한다. |
| `LOG_HOST` | 호스트마다 다른 고정 이름. 컨테이너를 교체해도 유지한다. |

`service_name`은 실제 Compose 서비스명에서 얻는다. `LOG_SERVICE_NAME`을 따로 지정하지 않는다. 단일 테넌트이므로 테넌트 헤더를 보내지 않는다. 사설 CA를 쓰면 CA 인증서를 읽기 전용으로 마운트하고 [config.alloy](config.alloy)의 `endpoint` 안에 `tls_config { ca_file = "/etc/alloy/ca.crt" }`를 추가한다.

## 검증과 기동

```sh
cd /srv/docs-hunter/alloy
./validate.sh
docker compose up -d --force-recreate alloy
docker compose ps
docker compose logs --tail=100 alloy
```

설정, 이미지 또는 수집 비밀번호를 바꿀 때도 검증 후 재생성한다. `validate.sh`는 Compose 설정, 전송 주소와 비밀번호 파일 형식, Alloy 구문을 검사한다. 실제 전송과 조회는 아래 과정으로 별도 확인한다.

1. Alloy 로그에 `starting tailing container`가 나타나면 새 문서 한 건을 업로드한다. 운영 스모크를 이미 실행한 경우 출력의 `Submitted job` 뒤 UUID를 사용해도 된다.
2. 로컬 PC에서 `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:16998:127.0.0.1:16998 user@server`로 중앙 서버에 터널을 연다. [Grafana](http://localhost:16998)에 Viewer로 로그인한다. 터널은 조회에만 필요하다.
3. 공용 로그 모니터링에서 최근 15분, 실제 환경, `docs-hunter`, 서비스 All, 해당 호스트를 선택한다. 본문에 UUID를 넣고 접수·선점·배정·실행·결과를 확인한다. Codex 결과 행은 묶음 종료 후에 보인다. [로그 스킬](../../.agent/skills/docs-hunter-logs/SKILL.md)에 LogQL과 오류 해석 방법이 있다.

## 수집 범위와 복구

- [수집 설정](config.alloy)은 15초 간격으로 컨테이너를 찾는다. 다른 Compose 프로젝트, 일회성 `compose run`, DB와 Alloy 자신은 제외한다. 읽기 위치가 없는 컨테이너는 Docker에 남아 있는 이전 로그도 읽는다. [Docker 수집 동작](https://grafana.com/docs/alloy/latest/reference/components/loki/loki.source.docker/#component-behavior)을 참고한다.
- 공용 Grafana 사용자는 다른 프로젝트의 로그도 볼 수 있다. [로그 함수](../../packages/data/src/log.ts)가 만든 순서와 형식의 JSON만 전송한다. 일반 텍스트, 추가 필드와 미등록 코드가 있는 행은 버린다. 필드, 이벤트 또는 코드가 바뀌면 Alloy 허용 목록과 테스트도 함께 갱신한다.
- 인덱스 라벨은 `environment`, `project`, `service_name`, `host`만 유지한다. `detected_level`은 Loki가 별도로 감지한 메타데이터일 수 있다. `jobId`는 본문에만 있다.
- 프록시의 POST 응답이 204이면 전송을 수락한 것이다. 400이면 라벨과 시각, 401·403이면 수집 계정과 파일 권한, 413·429이면 요청 크기와 수집 한도, TLS 오류면 인증서 체인을 확인한다. 전송 실패가 길어지면 로그가 유실될 수 있다.
- 수집만 중단하려면 이 디렉터리에서 `docker compose stop alloy`를 실행한다. 이전 설정을 복원하고 재검증 후 기동한다. `down -v`는 읽기 위치까지 지우므로 운영에서 사용하지 않는다.

## 격리된 통합 테스트

신뢰하는 Docker 호스트에서 저장소 루트의 `bash deploy/alloy/test.sh`를 실행한다. Docker Compose와 OpenSSL이 필요하다. 임시 프로젝트, 테스트 인증서와 테스트 계정, 내부 네트워크의 HTTPS 프록시와 Loki를 사용한다. 운영 `.env`와 비밀번호를 복사하지 않는다. 실제 로그 함수로 작성한 이벤트의 서비스별 조회, 라벨, 작업 ID 검색, 민감 필드와 일회성 컨테이너 제외, 수집기 및 워커 재생성을 검사한다. 종료 시 테스트 프로젝트와 전용 볼륨만 정리한다.
