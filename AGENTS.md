# AGENTS.md

이 저장소에서 작업하는 모든 코딩 에이전트(Claude Code, Codex, OpenCode 등)에 공통으로 적용되는 규칙.

## docs-hunter 설계

개발 전 [docs 디렉토리의 문서 목록](docs/AGENTS.md)에서 작업에 관련된 설계를 확인한다.
동작이나 계약을 변경할 때는 관련 설계와 [화면 초안](prototype/index.html)도 함께 점검한다.

## Commit · PR 규칙

- Turn이 끝날 때 Commit 가능한 변경사항이 있거나 Commit이 생겼다면, Commit → Push → PR 생성까지 수행한다.
- 사용자가 명시적으로 "PR을 생성하지 말라", "push하지 말라", "commit하지 말라"고 지시한 경우에만 해당 단계(및 그 이후 단계)를 수행하지 않는다.

## Git / 설정 Guardrail

- 보호 브랜치(`.agent/guardrails/protected-branches`에 나열된 브랜치)에 직접 push하지 않는다.
  작업 브랜치에 push하고 PR을 연다.
- PR은 어느 브랜치든 merge하지 않는다. merge는 사람이 한다.
- `git commit --amend`와 force push(`-f`, `--force`, `--force-with-lease`, `+refspec`)를 쓰지 않는다.
- setting 파일(`.claude/settings*.json`, `.agent/guardrails/`, `.agent/hooks/`,
  `script/generate-guardrails.sh`)은 수정하거나 실행하지 않는다. 읽기는 허용한다.
- 위 항목 외의 commit·push(`.agent/` 이하 포함)는 허용한다.

Claude Code에서는 `script/generate-guardrails.sh`가 생성하는 permission deny rule과
`.agent/hooks/`의 guard 훅(`branch-guard.mjs`, `setting-file-guard.mjs`)이 이를 강제한다.
Codex·opencode에서는 보호 브랜치 push와 PR merge만 permission rule로 강제된다.
