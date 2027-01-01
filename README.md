# docs-hunter

원격에서 문서 원문과 버전을 접수하고 워커가 배정한 Codex 세션이 문서별 HTML을 게시한다.
[설계 문서](docs/AGENTS.md)와 [화면 초안](prototype/index.html)에서 전체 흐름을 볼 수 있다.
원격 MCP를 에이전트에 연결하려면 [Codex, Claude Code, OpenCode 설정 안내](client-setup/SETUP.md)를 참고한다.

실행 앱은 `apps/`에, 공통 라이브러리는 `packages/`에 둔다.
[웹 앱](apps/web)이 [공통 인증 라이브러리](packages/auth)를 사용해 Web과 MCP의 OAuth 요청을 처리한다.

## 개발 환경과 기본 동작 확인

Node.js 24.20.0, pnpm 10.34.10, PostgreSQL 17을 사용한다. 빈 개발 DB의 연결 문자열을
`DATABASE_URL`에, 별도 테스트 DB의 연결 문자열을 `TEST_DATABASE_URL`에 설정한다.
두 DB 모두 스키마와 테이블을 생성할 권한이 필요하다. 저장소 루트에서 실행한다.

```bash
corepack enable pnpm
export CONFIG_PATH="$PWD/docs-hunter.yaml"
export DOCUMENT_ROOT="$HOME/.local/share/docs-hunter/documents"
mkdir -p "$DOCUMENT_ROOT"
pnpm install --frozen-lockfile
pnpm migrate
pnpm typecheck
pnpm test
```

1. `pnpm migrate`가 인증 → 문서 → 워커 순서로 완료되고 다시 실행해도 성공해야 한다.
2. 타입 검사와 테스트가 통과하고 PostgreSQL 통합 테스트가 생략되지 않았는지 확인한다.
3. `pnpm --filter @hunter/web dev`로 웹을 시작한다. 다른 터미널에서 예시 설정 기준으로
   `curl -fsS -H 'Host: docs.example' http://localhost:3000/.well-known/oauth-authorization-server`를 실행해
   응답의 `issuer`가 [설정 파일](docs-hunter.yaml)의 `auth.web`과 같은지 확인한다.

실제 로그인에는 예시 주소를 서비스의 HTTPS 주소로 바꾸고 각 서버 앞에 TLS 프록시를 둔다.
계정 생성 시에만 `AUTH_REALM`, `AUTH_USERNAME`, `AUTH_PASSWORD`를 환경에 제공해
`pnpm --filter @hunter/auth provision`을 실행한다. 출력한 사용자 ID로
`@hunter/data`의 `provisionProject`에서 프로젝트 권한을 지정한다.

Linux에서 전용 비루트 계정의 PATH에 네이티브 Codex CLI 0.180.0을 두고 전용 `CODEX_HOME`에서
ChatGPT로 로그인한다. 해당 계정으로 `pnpm --filter @hunter/codex start`를 실행한다.
렌더링 세션은 [apps/codex/agents/](apps/codex/agents/)를 프로젝트 루트로 쓴다. Codex 이미지에는
[하네스 디렉터리 전체](docs/codex-container.md#이미지와-하네스)가 숨김 파일까지 그대로 들어간다.
별도 터미널에서 `CODEX_GATEWAY_URL=http://127.0.0.1:8080 pnpm --filter @hunter/worker start`로
워커를 시작한다. 워커 설정을 바꾸면 재시작한다.
설계에서 미정인 본문 상한과 웹 상태 조회 주기는 각각 1 MiB와 3초를 기본값으로 둔다.

## Compose 인수 테스트

Linux에서 Docker Engine 25 이상, Compose 2.24.4 이상, Bash, OpenSSL을 준비한다.
저장소 루트에서 위 버전의 Node.js와 pnpm으로 다음을 실행한다. 호스트의
18870, 15432, 14443 포트가 비어 있어야 한다.

```bash
pnpm install --frozen-lockfile
pnpm --filter @hunter/acceptance exec playwright install --with-deps chromium
deploy/compose-test.sh
```

스크립트가 앱과 Codex 이미지를 빌드한 뒤 임시 PostgreSQL에 마이그레이션을 적용하고,
[Playwright 인수 테스트](apps/acceptance/README.md) 중 원문 확인이 끝나면 모의 워커를 시작한다.
종료 시 테스트 전용 컨테이너와 볼륨을 삭제한다. 운영 DB나 Codex 설치·로그인이 필요 없다.
빌드만 하려면 `deploy/compose-build.sh`, 같은 이미지를 다시 시험하려면
`SKIP_BUILD=1 deploy/compose-test.sh`를 실행한다. 두 명령은 공통으로
`IMAGE_PREFIX`(기본 `docs-hunter`)와 `IMAGE_TAG`(기본 `local`)를 사용한다.
기본 이미지 이름은 `docs-hunter-app:local`과 `docs-hunter-codex:local`이다.

## 운영 Compose

앱, 워커와 Codex의 JSON 로그는 [작업 로그 설계](docs/rendering.md#작업-로그)를 따른다.
같은 Docker 호스트의 공용 Loki로 전송하려면 [Grafana Alloy](deploy/alloy/README.md)를 별도로 설치한다.
Alloy는 기존 `app-services` 네트워크에서 `loki:3100`으로 직접 전송한다.
[docs-hunter-logs 스킬](.agent/skills/docs-hunter-logs/SKILL.md)로 업로드 응답 또는 스모크 테스트의
`jobId`를 따라 접수부터 재시도와 게시 결과까지 확인할 수 있다.

[GitHub Actions 설정](deploy/README.md#github-actions-준비) 후 **Actions → CI → Run workflow**에서 `main`을 선택하고 `version`에 새 버전(예: `1.2.3`)을 입력한다.
CI는 프로젝트와 MCP 서버에 같은 버전을 적용한다. [검증과 인수 테스트](docs/jenkins-pipeline.md)를 통과하면
루트 및 워크스페이스의 `package.json` 변경을 `main`에 반영하고 앱과 Codex 이미지를 Docker Hub에 게시한다.

| 버전 예시 | 같은 버전 재빌드 | 두 이미지에 게시하는 태그 |
| --- | --- | --- |
| `1.2.3` | 차단 | `1.2.3`, `latest`, `latest-SNAPSHOT` |
| `1.2.3-rc.1` | 차단 | `1.2.3-rc.1`, `latest`, `latest-SNAPSHOT` |
| `1.2.44-SNAPSHOT` | 허용 | `1.2.44-SNAPSHOT`, `latest-SNAPSHOT` |

[Jenkins 운영 배포](deploy/README.md#운영-배포-절차)에서 `USE_LATEST_SNAPSHOT`을 해제하면 최근에 게시한 일반 버전(`latest`)을 배포한다.
선택하면 스냅샷을 포함해 가장 최근에 게시한 빌드(`latest-SNAPSHOT`)를 배포한다.
Jenkins는 커밋이나 이미지 라벨을 비교하지 않고 선택한 태그로 받은 두 이미지의 다이제스트를 고정한다. 두 저장소의 태그 갱신이 끝난 뒤 배포한다.
배포 성공 후 운영 호스트에는 현재와 직전 릴리스의 이미지를 보관하고 [더 오래된 미사용 이미지를 정리](deploy/README.md#운영-호스트의-이미지-정리)한다.
운영 스모크 테스트는 일반 배포에서 `SMOKE_TEST`를 선택한 경우에만 실행한다.
Jenkins는 `WEB_URL`을 [설정 파일](docs-hunter.yaml)의 `auth.web`에 기록한다. 수동 배포 시에는 이 값에 서비스 HTTPS 주소를 지정하고
`renderer.provider`를 `codex`로 유지한다. 호스트의 TLS 프록시는 원래 Host와 요청 경로를
보존하고 `X-Forwarded-Proto`를 `https`로 설정한다.

운영 Compose는 앱, 워커, Codex 세 컨테이너를 실행한다. 세 컨테이너는 기존 외부 Docker 네트워크 `docs-hunter-net`을 통해 독립 PostgreSQL 컨테이너에 연결한다.
서비스 도메인의 모든 요청을 `127.0.0.1:8870`으로 전달한다.
`app`은 문서 도메인의 `/mcp`와 `/.well-known/oauth-protected-resource/mcp`를 MCP로 보낸다.
웹은 같은 도메인에서 문서 화면과 API, OAuth 메타데이터, 인가, 등록, 토큰 요청을 처리한다. 다른 Host는 404로 거절한다.
워커는 같은 앱 이미지로 독립 실행한다. 워커와 Codex만 내부망에서 `http://codex:8080`으로 통신한다.
게이트웨이는 공유 DB 네트워크에서도 접근할 수 있으므로 신뢰하는 단일 호스트와 네트워크에서만 사용한다.
세 컨테이너가 같은 `documents` 볼륨을 `/var/lib/documents`에 마운트한다. 운영 DB와 함께 백업한다.
**기존 DB에 원문이 있는 설치는 [볼륨 전환 절차](deploy/README.md#문서-볼륨으로-첫-전환)에 따라 쓰기를 차단한 뒤 Jenkins에서 `MIGRATE_DOCUMENT_VOLUME`을 최초 한 번만 선택한다.**

Jenkins 배포에서는 [Folder Properties와 DB 자격 증명](deploy/README.md#5-운영-자격-증명)으로 접속 문자열을 자동 생성한다.
수동 배포 환경에 검증한 이미지의 다이제스트 참조(`APP_IMAGE`, `CODEX_IMAGE`)와 `DATABASE_URL`을 설정한다.
PostgreSQL에 전용 데이터베이스와 마이그레이션 권한이 있는 계정을 준비한다. 주소는 세 컨테이너에서
접속할 수 있어야 한다. 컨테이너의 `localhost`는 컨테이너 자신을 가리킨다. 암호의 특수 문자는 URL 인코딩한다.

```dotenv
DATABASE_URL=postgresql://hunter:password@docs-hunter-postgres:5432/hunter
```

다른 설정 파일은 `CONFIG_FILE`로 지정한다.
앱과 워커의 node 사용자(UID 1000)가 이 파일을 읽을 수 있어야 한다.

호스트에서 Codex 전용 비루트 계정으로 아래 값을 준비한다. CLI는 이미지에 포함된다.
`CODEX_HOME`은 저장소·빌드 경로 밖에 두고, 호스트 키링 없이 파일로 로그인 상태를
저장하는 전용 디렉터리를 사용한다. 개인 설정, 플러그인, 다른 서비스의 토큰을 두지 않는다.

```bash
export CODEX_HOME=/var/lib/docs-hunter/codex
export CODEX_UID="$(id -u)" CODEX_GID="$(id -g)"
# 상위 디렉터리에 쓰기 권한이 있는 전용 계정으로 최초 한 번 준비
install -d -m 700 "$CODEX_HOME"
codex login  # ChatGPT 로그인
codex login status
```

이미 로그인했다면 해당 경로와 소유 계정의 UID·GID를 사용하고 상태만 확인한다.
배포 셸에 위 세 변수를 설정한다. Compose는 Codex에만 로그인 디렉터리를 읽기·쓰기로 연결한다.
디렉터리 권한을 0700으로 유지한다. 재인증 시 워커와 Codex를 순서대로 중지하고 같은 전용 계정으로
로그인을 갱신한 다음 아래 기동 순서를 따른다. 기존 설치 전환 시 [배포 안내](deploy/README.md)를 먼저 확인한다.

```bash
set -e
export COMPOSE_PROJECT_NAME=docs-hunter
docker compose pull app codex
docker compose run --rm --no-deps --user node app pnpm migrate
docker compose up -d --no-deps --wait codex
docker compose up -d --no-deps --wait app worker
docker compose ps
```

Jenkins 최초 설치에서는 [운영 자격 증명](deploy/README.md#5-운영-자격-증명)에 `docs-hunter-prod-bootstrap`을 등록하고 `BOOTSTRAP`을 선택하면 첫 계정과 `team` 영역의 프로젝트(기본값 `docs-hunter`)가 생성되고 읽기·쓰기 권한이 부여된다.

수동 설치 또는 추가 계정 생성 시 관리자 셸에서 다음을 실행한다. 예시는 사용자 `alice`에게 같은 인증
영역의 `example` 프로젝트 읽기·쓰기 권한을 부여한다. 기존 계정에는 두 번째 명령
블록만 실행한다. 프로젝트 이름과 사용자 이름은 실제 값으로 바꾼다.

```bash
export AUTH_REALM=team AUTH_USERNAME=alice
read -rs -p '새 계정 암호 입력 ' AUTH_PASSWORD
export AUTH_PASSWORD
docker compose exec -e AUTH_REALM -e AUTH_USERNAME -e AUTH_PASSWORD app pnpm --filter @hunter/auth provision
unset AUTH_PASSWORD
```

```bash
docker compose exec -T -w /srv/apps/mcp -e AUTH_USERNAME=alice -e PROJECT=example app \
  node --import tsx --input-type=module <<'JS'
import { Pool } from 'pg'
import { provisionProject } from '@hunter/data'
const db = new Pool({ connectionString: process.env.DATABASE_URL })
try {
  const { rows: [account] } = await db.query(
    'SELECT id, realm FROM auth_accounts WHERE username = $1', [process.env.AUTH_USERNAME])
  if (!account) throw new Error('Unknown account')
  console.log(await provisionProject(db, {
    realm: account.realm, userId: account.id, project: process.env.PROJECT,
    read: true, write: true,
  }))
} finally {
  await db.end()
}
JS
```

실제 공급자 연결과 강제 종료 복구는 [워커 수용 테스트](apps/worker/README.md)로 별도 검증한다.

## gdp-project-agent-template

코딩 에이전트(Claude Code, Codex, OpenCode 등)에 공통으로 적용할 규칙을 담은 프로젝트 템플릿.

`.agent/`와 `AGENTS.md`가 에이전트 관련 설정의 **source of truth**다. 리포지토리에는 특정
에이전트 전용 파일을 두지 않고, 각 에이전트가 요구하는 경로는 setup 스크립트가 링크로 생성한다.

## Setup

클론 직후 한 번 실행한다. 어느 디렉터리에서 실행해도 동작한다.

**Linux / macOS**

```bash
chmod +x script/setup-agent-links.sh   # 최초 1회, 실행 권한이 없는 경우
./script/setup-agent-links.sh
```

**Windows PowerShell**

```powershell
.\script\setup-agent-links.ps1
```

### 에이전트 선택

터미널에서 실행하면 세팅할 에이전트를 고르는 체크리스트가 먼저 뜬다. 여러 에이전트를 동시에
선택할 수 있다. 처음에는 모두 선택되어 있으므로 Enter만 누르면 세 에이전트를 모두 세팅한다.

```text
Select the agents to set up (any number):
  Up/Down move  Space toggle  a all/none  Enter confirm  q cancel

  > [x] Claude Code   .claude/, .mcp.json, CLAUDE.md
    [x] Codex         .agents/skills, .codex/rules
    [x] OpenCode      .agents/skills, .opencode/commands, opencode.json
```

| 키 | 동작 |
|---|---|
| `↑` / `↓`, `k` / `j` | 커서 이동 |
| `Space` | 커서 위치의 에이전트 선택·해제 |
| `a` | 전체 선택 / 전체 해제 |
| `Enter` | 확정. 하나도 선택하지 않으면 확정되지 않고 안내 문구를 보여 준다 |
| `q`, `Esc`, `Ctrl-C` | 취소. 아무것도 바꾸지 않고 종료한다 (exit code 1, `Ctrl-C`는 130) |

체크리스트 없이 대상을 지정하려면 옵션을 쓴다. 에이전트 id는 `claude`, `codex`, `opencode`다.

```bash
./script/setup-agent-links.sh --agents claude,codex   # 줄여서 -a claude,codex, 여러 번 쓰면 합친다
./script/setup-agent-links.sh --all
./script/setup-agent-links.sh --help
```

```powershell
.\script\setup-agent-links.ps1 -Agents claude,codex
.\script\setup-agent-links.ps1 -All
.\script\setup-agent-links.ps1 -Help
```

터미널이 없으면 체크리스트를 띄우지 않고 모든 에이전트를 세팅하며, 출력의 `agents:` 아래에
그 사실을 표시한다. 터미널 판정 기준은 다음과 같다.

- **Bash** — stdin과 stderr가 모두 터미널이고, `TERM`이 설정되어 있으며 `dumb`가 아니어야 한다.
  체크리스트는 stderr에 그리므로 stdout을 리다이렉트해도 체크리스트가 뜨고, stdout에는 아래
  결과만 남는다.
- **PowerShell** — 입력과 출력이 모두 리다이렉트되지 않았고 `-NonInteractive`
  (`--noninteractive`)로 실행하지 않았어야 한다. Linux·macOS의 pwsh에서는 Bash와 같이 `TERM`도
  설정되어 있고 `dumb`가 아니어야 한다. 세션 안의 `*>`·`6>` 리다이렉트는 판정에 영향이 없고,
  체크리스트는 그 경우에도 콘솔에 그린다.

CI, 파이프·리다이렉트, 대부분의 코딩 에이전트 셸이 "터미널 없음"에 해당한다. 반대로
pseudo-terminal을 할당하는 자동화(`docker run -t`, `ssh -t` 등)에서는 체크리스트가 뜬 채 키 입력을
기다리므로 `--all` / `-All` 또는 `--agents` / `-Agents`를 넘긴다.

Bash 스크립트는 macOS 기본 bash 3.2에서도 동작한다.

출력 예:

```text
Agent resource setup
  project root: /home/you/gdp-project-agent-template
  agents:       Claude Code, Codex, OpenCode

[OK]     skills       .claude/skills -> .agent/skills
[OK]     skills       .agents/skills -> .agent/skills
[SKIP]   rules        .agent/rules does not exist
[SKIP]   agents       .agent/agents does not exist
[OK]     commands     .claude/commands -> .agent/commands
[OK]     commands     .opencode/commands -> .agent/commands
[OK]     mcp          .mcp.json -> .agent/mcp.json
[OK]     instructions CLAUDE.md -> AGENTS.md
[OK]     guardrails   .claude/settings.json -> .agent/guardrails/claude-settings.json
[OK]     guardrails   opencode.json -> .agent/guardrails/opencode.json
[OK]     guardrails   .codex/rules/guardrails.rules -> .agent/guardrails/codex.rules

Done.
```

몇 번을 실행해도 결과가 같다(idempotent). 두 번째 실행부터는 `already points to`로 보고한다.
나중에 다른 에이전트를 추가로 세팅하려면 다시 실행해 그 에이전트를 선택하면 된다.

### Mapping

링크는 "생성 조건" 열의 에이전트 중 하나 이상을 선택했을 때만 만든다.

| Source | Target | 생성 조건 (선택한 에이전트) | 이 경로를 읽는 에이전트 |
|---|---|---|---|
| `.agent/skills` | `.claude/skills` | Claude Code | Claude Code, opencode |
| `.agent/skills` | `.agents/skills` | Codex 또는 OpenCode | Codex, opencode |
| `.agent/rules` | `.claude/rules` | Claude Code | Claude Code |
| `.agent/agents` | `.claude/agents` | Claude Code | Claude Code (subagents) |
| `.agent/commands` | `.claude/commands` | Claude Code | Claude Code |
| `.agent/commands` | `.opencode/commands` | OpenCode | opencode |
| `.agent/mcp.json` | `.mcp.json` | Claude Code | Claude Code (project MCP) |
| `AGENTS.md` | `CLAUDE.md` | Claude Code | Claude Code v2.1.277 미만 |
| `.agent/guardrails/claude-settings.json` | `.claude/settings.json` | Claude Code | Claude Code |
| `.agent/guardrails/opencode.json` | `opencode.json` | OpenCode | opencode |
| `.agent/guardrails/codex.rules` | `.codex/rules/guardrails.rules` | Codex | Codex |

리소스를 추가할 때는 두 스크립트의 mapping 테이블에 각각 한 줄만 추가하고, 그 링크가 필요한
에이전트 id를 함께 적는다 (`directory_links()`의 `name|agents|source|target` /
`$DirectoryLinks`의 `Agents`). 에이전트 목록 자체는 Bash의 `agent_ids` 등 배열과
PowerShell의 `$AgentCatalog`에 있다.

Target 경로는 각 에이전트의 공식 탐색 경로를 조사해 정한 것이다.

- **Skills** — Claude Code는 `.claude/skills`, Codex는 `.agents/skills`를 스캔한다. opencode는
  `.opencode/skills`, `.claude/skills`, `.agents/skills`를 모두 스캔하므로 별도 링크가 필요 없다.
  OpenCode만 선택해도 `.agents/skills`를 만들므로 opencode는 항상 스킬을 읽는다.
  세 에이전트 모두 `SKILL.md` + `name`/`description` frontmatter 형식이 같고 symlink를 따른다.
- **Rules / Subagents** — Claude Code 전용 기능이다. `.claude/rules`는 `.md`를 재귀 탐색하며
  `paths` frontmatter로 특정 파일에만 적용할 수 있다. subagent는 `.claude/agents/*.md`다.
- **Commands** — Claude Code는 `.claude/commands`, opencode는 `.opencode/commands`다.
  **Codex는 project-scoped custom prompt를 지원하지 않는다**(user-level `~/.codex/prompts/`만
  지원하며, 해당 기능 자체가 skill로 대체되며 deprecated). 따라서 Codex용 command 링크는 없고,
  Codex에서는 `.agents/skills`로 등록된 스킬이 이름·description으로 트리거된다.
- **CLAUDE.md** — Claude Code v2.1.277부터 `AGENTS.md`를 직접 읽으므로 원래는 불필요하다.
  구버전과 `AGENTS.md`를 읽지 못하는 세션을 위해 링크로만 생성하고 커밋하지 않는다.
  `CLAUDE.md`가 있으면 Claude Code는 그 파일만 읽지만, 링크라 내용이 `AGENTS.md`와 같다.

### MCP 처리

MCP는 다른 리소스와 다르다. Claude Code의 project-scoped MCP 설정은 디렉터리가 아니라
프로젝트 루트의 **단일 파일 `.mcp.json`**이고 형식은 `{"mcpServers": {...}}`다.
`.claude/mcp` 같은 경로는 존재하지 않으므로 만들지 않는다.

정본은 **`.agent/mcp.json`** 단일 파일이고, Claude Code의 `.mcp.json` 형식을 그대로
사용하므로 변환 없이 파일 단위로 링크한다. 서버를 추가할 때는 이 파일만 수정한다.

```json
{
  "mcpServers": {
    "example-http": {
      "type": "http",
      "url": "https://example.com/mcp"
    },
    "example-stdio": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@example/mcp-server"],
      "env": {}
    }
  }
}
```

템플릿에는 서버가 없는 빈 상태(`{"mcpServers": {}}`)로 들어 있다. 유효한 JSON이므로
링크는 항상 생성되며, 서버가 등록될 때까지 Claude Code에 아무 영향이 없다.

`claude mcp add --scope project`로 서버를 추가하면 `.mcp.json`에 쓰는데, 그 경로가 링크라
결과적으로 `.agent/mcp.json`에 기록된다. 의도된 동작이다. Windows에서 hard link로 연결된
경우에는 아래 Windows 참고의 주의사항을 먼저 확인한다.

local scope(`~/.claude.json`, 개인·현재 프로젝트)와 user scope(`~/.claude.json`, 개인·모든
프로젝트)는 홈 디렉터리에 저장되므로 이 파일의 범위를 벗어난다.

### 안전 동작

- **실제 디렉터리·파일은 절대 덮어쓰지 않는다.** target이 링크가 아닌 실제 데이터면
  `[ERROR]`로 해당 리소스만 실패 처리하고 그대로 남긴다.
- **잘못된 링크는 링크만 교체한다.** 다른 곳을 가리키거나 끊어진 링크는 제거 후 재생성하며,
  링크가 가리키던 데이터에는 영향이 없다. `rm -rf`, `Remove-Item -Recurse`는 사용하지 않는다.
- **리소스는 독립적으로 처리한다.** `.agent/rules`가 없어도 나머지 설정은 정상 진행된다.
- **`.agent` 자체가 없으면** 설정 오류로 보고 non-zero exit code로 종료한다. 체크리스트보다 먼저
  확인하므로 선택을 마친 뒤에 실패하는 일은 없다.
- **선택하지 않은 에이전트의 링크는 건드리지 않는다.** 이전 실행에서 만든 링크도 삭제하지 않는다.
  더 이상 필요 없으면 링크를 직접 지운다(`rm .codex/rules/guardrails.rules`처럼 링크만 지우면
  원본은 남는다). Windows의 directory junction은 `cmd /c rmdir .opencode\commands`로 지우고,
  `Remove-Item -Recurse`는 쓰지 않는다 — junction이 가리키는 원본 내용까지 지울 수 있다.
- Claude Code를 선택했을 때 `.claude/`가 없으면 생성하되 기존 내용은 보존한다.

### Windows 참고

- 디렉터리는 **directory junction**(`New-Item -ItemType Junction`)을 사용한다. 관리자 권한과
  Developer Mode가 모두 필요 없다.
- `.mcp.json`과 `CLAUDE.md`는 단일 파일이라 junction을 쓸 수 없다(junction은 디렉터리만 가리킨다).
  파일 symbolic link를 먼저 시도하고, 실패하면 hard link로 fallback한다. hard link는 NTFS
  동일 볼륨에서 권한 상승 없이 생성된다. **파일 복사 fallback은 없다** — 복사본은 원본 추적이
  조용히 끊기기 때문이다. 둘 다 실패하면 이유와 해결 방법을 출력하고 실패 처리한다.
- hard link 주의: 에디터가 "임시 파일 작성 후 이름 변경" 방식으로 저장하면 hard link가 끊어져
  양쪽 내용이 갈라진다. 스크립트는 재실행 시 내용 해시로 이를 감지해 `[ERROR]`로 알리며,
  어느 쪽이 최신인지 임의로 판단하지 않는다.

### Git

디렉터리 링크·junction은 `.gitignore`로 제외한다. junction은 절대 경로를 저장해 머신 간
공유가 불가능하고, 링크는 각자 setup 스크립트로 만드는 local artifact다. `CLAUDE.md`도
같은 이유로 제외하며, 공유되는 원본은 커밋되는 `AGENTS.md`다.

## Git guardrails

에이전트가 다음을 하지 못하도록 각 에이전트의 **tool permission deny rule**로 막는다.

1. 보호 브랜치에 직접 push — 기본값 `dev`, `develop`, `qa`, `stg`, `prod`, `main`, `release`
2. PR merge
3. amend commit / force push (Claude Code만)
4. setting 파일 수정 (Claude Code만)

deny rule은 모델의 판단과 무관하게 harness가 명령을 실행하기 전에 패턴으로 차단하므로
결정론적이다. Claude Code에서는 `bypassPermissions`·`auto` 모드에서도 적용된다.

### 보호 브랜치 변경

정본은 `.agent/guardrails/protected-branches`(한 줄에 하나, `#` 주석)다. 수정 후 생성
스크립트를 실행하고 결과 파일을 함께 커밋한다. Windows에서는 Git Bash로 실행한다.

```bash
./script/generate-guardrails.sh
```

생성 결과(`.agent/guardrails/` 아래 3개 파일)는 손으로 고치지 않는다. 다시 생성하면 덮어쓴다.
`release/*`처럼 `*` glob을 쓸 수 있으나 Codex는 literal token만 매칭하므로 glob 항목을 건너뛴다.

### 차단 범위

| 차단 대상 | Claude Code | opencode | Codex |
|---|---|---|---|
| `git push <remote> <보호 브랜치>` (`+b`, `src:b`, `:b`, `refs/heads/b`, flag 포함) | O | O | O (remote는 `origin`·`upstream`, 앞쪽 flag 3개까지) |
| `git -C <dir> push …`, `git -c k=v push …` | O | O | X |
| 대상이 명령에 드러나지 않는 push: `git push`, `git push origin`, `… HEAD`, `… @`, `--all`, `--branches`, `--mirror` | O | O | `HEAD`·`@`·`--all` 등만 O, bare `git push`/`git push origin`은 X |
| `gh api`로 보호 브랜치 ref·contents 갱신, `gh api …/merges` | O | O | X |
| `gh pr merge`, `glab mr merge` | O | O | O |
| `gh api`의 PR merge REST·GraphQL (`pulls/*/merge`, `mergePullRequest`, `enablePullRequestAutoMerge`) | O | O | X |
| MCP의 PR merge tool (`mcp__*__*merge_pull_request*`, `mcp__*__*auto_merge*`) | O | X | X |

대상 브랜치가 명령에 드러나지 않는 push는 현재 브랜치에 따라 보호 브랜치로 갈 수 있지만
패턴으로는 현재 브랜치를 알 수 없다. 그래서 Claude Code·opencode에서는 이런 push를 모두
막고, push는 `git push -u origin <feature-branch>`처럼 대상을 명시하게 한다.

### 한계

permission rule은 에이전트가 쓴 **명령 문자열**을 매칭하므로 같은 동작의 다른 표현까지 막는
보안 경계가 아니다. 다음은 막지 못한다.

- `sh -c '…'`, `/usr/bin/git push …`, 스크립트·Makefile·git alias 안에서의 push
- 따옴표로 감싼 브랜치 이름(`git push origin "main"`), `origin` 외 remote 이름만 쓴 push
- Codex: 위 표에서 X인 항목. prefix rule은 literal token prefix만 매칭하고 명령의 끝을 지정할 수 없다
- opencode: MCP tool 호출

실제 보호는 원격 저장소의 branch protection / ruleset(직접 push 금지, PR 필수)으로 보장하고,
이 guardrail은 에이전트가 그 이전에 멈추도록 하는 1차 방어선으로 쓴다.

### Claude Code guard 훅 (`.agent/hooks/*.mjs`)

Claude Code에서는 deny rule에 더해 `PreToolUse` 훅이 명령을 파싱해 최종 판정한다. 생성되는
`claude-settings.json`에 deny rule과 함께 훅 등록이 들어간다. 훅은 관심사별로 나뉜다.

- `branch-guard.mjs`: 보호 브랜치 push, PR merge, amend commit / force push.
  보호 브랜치 목록은 `.agent/guardrails/protected-branches`에서 읽는다(`*` glob 포함).
  refspec의 destination과, refspec이 없을 때 현재 브랜치·upstream으로 판정하므로
  `git -C . push origin HEAD:main`, 따옴표로 감싼 브랜치 이름 같은 변형도 막는다.
  `gh -R owner/repo pr merge`, merge용 `gh alias`, GraphQL `mergeBranch`도 막는다.
- `setting-file-guard.mjs`: setting 파일 수정. 대상은 `.claude/settings*.json`,
  `~/.claude/settings*.json`, `.agent/guardrails/**`, `.agent/hooks/**`,
  `script/generate-guardrails.sh`다. Edit/Write 도구와 Bash 모두 막는다.
  읽기(`cat`, `jq`, `find`, `node --check`, `cd`, `for` 루프, `git diff`/`log`/`add`/`commit` 등)는
  모두 허용한다. 명령의 한 부분에서 setting 파일을 가리킨 뒤 다른 부분이 이름 없이 건드릴 수
  있는 형태(`cd`, `for`, `$(...)`, `xargs`, 변수 대입)는 명령 전체가 읽기여야 통과한다.
  생성 스크립트 실행도 setting 파일을 다시 쓰므로 막는다.
- `lib/common.mjs`: 두 훅이 공유하는 입력 파싱·명령 토큰화 유틸리티.

훅은 Node.js(`node`)로 실행되며 npm 의존성이 없다. `node`가 없으면 에러 없이
경고(`[guard] Node.js를 찾을 수 없어 guard 훅을 건너뜁니다...`)만 표시하고 deny rule만 적용된다.
에이전트는 이 규칙 자체를 바꿀 수 없으므로, 보호 브랜치·훅 변경과 생성 스크립트 실행은 사람이 한다.

### 에이전트별 주의

- **Claude Code** — `.claude/settings.json`은 생성 파일로 가는 링크다. 개인 permission은
  `.claude/settings.local.json`에 둔다. `/permissions`에서 project 설정에 rule을 추가하면 링크를
  따라 생성 파일이 바뀌고 다음 생성 때 사라진다.
- **opencode** — 마지막으로 매칭된 rule이 이긴다. 다른 설정에서 더 넓은 `allow`를 이 rule들보다
  뒤에 추가하면 deny가 무력화된다.
- **Codex** — project의 `.codex/` layer는 **신뢰된 프로젝트**에서만 로드된다. 처음 실행할 때
  프로젝트를 trust해야 `.codex/rules/guardrails.rules`가 적용된다. 확인:
  `codex execpolicy check --rules .codex/rules/guardrails.rules git push origin main`
  → `"decision": "forbidden"`.

## 구조

```text
AGENTS.md                                 # 모든 에이전트 공통 진입점 (committed)
.agent/                                   # 벤더 중립 정본 (committed)
  skills/project-documentation/
    SKILL.md                              # 문서화 Rule 정본
    references/document-types.md          # 문서 9종별 판정 기준
  skills/sdd-workflow/
    SKILL.md                              # SDD 워크플로우 진입점 (단계 스킬을 순서대로 호출)
    scripts/timeline.mjs                  # 단계별 수행 시간·토큰 사용량 기록/집계
  skills/sdd-<stage>/SKILL.md             # SDD 단계 스킬 8종 (explore ~ report)
  skills/conventional-commit/SKILL.md     # Conventional Commits 커밋 (sdd-report가 호출)
  commands/doc-sync.md                    # /doc-sync
  mcp.json                                # MCP 설정 정본 (빈 상태로 포함)
  guardrails/
    protected-branches                    # 보호 브랜치 목록 정본
    claude-settings.json                  # 생성됨: Claude Code permission
    opencode.json                         # 생성됨: opencode permission
    codex.rules                           # 생성됨: Codex execpolicy rule
  hooks/
    branch-guard.mjs                      # Claude Code 훅: 보호 브랜치·PR merge·amend/force push
    setting-file-guard.mjs                # Claude Code 훅: setting 파일 수정 차단
    lib/common.mjs                        # guard 훅 공용 유틸리티
script/
  setup-agent-links.sh                    # Linux / macOS
  setup-agent-links.ps1                   # Windows PowerShell
  generate-guardrails.sh                  # guardrail permission 파일 생성
```

