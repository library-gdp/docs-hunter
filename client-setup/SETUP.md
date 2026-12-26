# docs-hunter MCP 클라이언트 설정

배포된 docs-hunter에 원격 HTTP로 연결한다. 클라이언트가 실행되는 환경에서 서비스에 접속할 수 있어야 한다.
서비스의 HTTPS 주소와 docs-hunter 계정, 조회할 프로젝트의 읽기 권한을 준비한다.

## 1. 사용하는 클라이언트에 서버 등록

아래에서 한 가지를 선택한다. 예시의 `https://docs.example/mcp`를 **실제 웹 서비스 주소에 `/mcp`를 붙인 URL**로 바꾼다.
설정 파일이 이미 있으면 기존 항목을 유지하고 아래 표의 항목만 추가하거나 갱신한다.
프로젝트 설정은 해당 에이전트를 실행할 저장소 루트에 둔다.

| 클라이언트 | 예시 파일 | 설정 위치 | 추가할 항목 |
| --- | --- | --- | --- |
| [Codex](https://developers.openai.com/codex/mcp/) | [codex.toml](codex.toml) | 사용자 `~/.codex/config.toml` 또는 신뢰한 프로젝트의 `.codex/config.toml` | `[mcp_servers.docs-hunter]` |
| [Claude Code](https://code.claude.com/docs/en/mcp) | [claude-code.json](claude-code.json) | 프로젝트 `.mcp.json` | `mcpServers` 안의 `docs-hunter` |
| [OpenCode](https://opencode.ai/docs/mcp-servers/) | [opencode.json](opencode.json) | 프로젝트 `opencode.json` | `mcp` 안의 `docs-hunter` |

## 2. 연결 승인

프로젝트 루트에서 사용하는 클라이언트의 절차를 따른다.

- **Codex** — `codex mcp get docs-hunter`로 URL을 확인하고 `codex mcp login docs-hunter`를 실행한다.
  콜백 주소 불일치로 실패하면 동적 등록을 지원하는 버전에서
  `codex mcp login docs-hunter --oauth-client-registration dcr`로 다시 시도한다.
- **Claude Code** — `claude`를 시작하고 프로젝트 MCP 서버 사용을 승인한다.
  세션에서 `/mcp`를 입력하고 `docs-hunter`를 선택해 인증을 시작한다.
- **OpenCode** — `opencode mcp auth docs-hunter`를 실행한다.
  승인 후 `opencode mcp list`에서 연결 상태를 확인한다.

브라우저에서 사용자가 직접 docs-hunter에 로그인하고 계정, 클라이언트와 요청 권한을 확인한 뒤 승인한다.
웹에 이미 로그인했어도 각 클라이언트의 첫 연결은 따로 승인한다.
비밀번호나 토큰을 설정 파일이나 에이전트 대화에 넣지 않는다.

## 3. 읽기 전용으로 확인

새 세션에서 아래 요청의 `my-project`를 권한이 있는 실제 프로젝트 이름으로 바꿔 에이전트에게 전달한다.

> docs-hunter MCP의 list_documents를 {"project":"my-project","view":"recent"}로 호출해
> 최근 문서 수만 알려 줘. 문서는 업로드하지 마.

`count`가 0이어도 조회에 성공하면 연결된 것이다. 프로젝트 이름은 대소문자를 구분한다.
리소스 읽기를 지원하는 클라이언트에서는 `docs-hunter://projects`의 `project` 값으로 이름을 확인할 수 있다.

- 서버가 보이지 않으면 설정 파일 위치와 프로젝트 신뢰·승인 상태를 확인하고 클라이언트를 다시 시작한다.
- 인증이 만료되거나 철회되면 2단계에서 다시 로그인한다.
- 프로젝트 조회가 거부되면 로그인한 계정과 프로젝트 읽기 권한을 확인한다.

[인증 흐름](../docs/authentication.md)과 [MCP 도구 및 인자](../docs/mcp.md)에서 자세한 내용을 확인할 수 있다.
