# docs-hunter 설계 문서

[루트 규칙](../AGENTS.md)을 따르고 아래 순서로 읽는다. 초기 설계안과 현재 구현이 다를 수 있다. 실제 저장 구조는 데이터 아키텍처에서 확인한다.

1. [제품 요구사항과 화면 흐름](requirements.md) — 사용자, 문서 유형, 웹 열람, 수용 테스트
2. [원격 서비스 구조](architecture.md) — 원격 접수, 프로젝트 식별, 버전 및 작업 저장
3. [데이터 아키텍처](data-architecture.md) — 테이블 관계, 문서 볼륨, 접수와 게시의 일관성, 보존과 복구
4. [Web과 MCP의 공통 인증](authentication.md) — 로그인, 토큰 발급·검증·철회와 만료 정책
5. [MCP 명세](mcp.md) — 도구·리소스·프롬프트와 수용 테스트
6. [렌더링 워커와 에이전트 SDK](rendering.md) — 의존성 방향, 설정, 세션 회수, HTML 게시
7. [Agent 모듈 API 명세](agent-api.md) — Renderer 인터페이스, 공급자별 세션 계약, 오류와 재시도
8. [기능정의서](functional-specification.md) — MCP Client 에이전트의 문서 관리·작업별 문서 기능, 웹 동작, 상태별 처리와 수용 시나리오
9. [초기 기술 스택 제안](tech-stack.md) — 기술 선택 근거, 실행 구조와 구현 전 검증 기준
10. [GitHub Actions CI와 Jenkins CD 실행 흐름](jenkins-pipeline.md) — 수동 실행, 테스트, 이미지 게시와 배포 태그 선택
11. [Codex 전용 컨테이너 분리](codex-container.md) — 워커와 실행 환경 분리, 인증 재사용, 통신 계약과 배포 전환

문서를 추가하거나 이동하면 이 목록을 갱신한다. 상태 이름을 바꿀 때는 [MCP 명세](mcp.md)의 응답, 워커 전이와 [프로토타입](../prototype/index.html)의 표시를 함께 확인한다.

에이전트에서 배포된 서비스에 연결하는 방법은 [MCP 클라이언트 설정](../client-setup/SETUP.md)을 참고한다.
