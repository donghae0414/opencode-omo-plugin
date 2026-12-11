# AGENTS.md

## 문체

문서와 코드 주석은 ASD-STE100(Simplified Technical English)의 스타일을 따라 한국어로 쓴다. README.md만 영어로 쓰고, 같은 스타일을 따른다.

## 하네스 현황

- [docs/harness-status.md](docs/harness-status.md)에는 모든 하네스 항목과 그 상태가 있다. 한 행은 항목 하나(훅, 서브에이전트, 도구, 명령, 옵션, TUI 조각, 스킬 중 하나)이다. 다음 항목을 고르기 전에 이 문서를 읽는다.
- PR마다 그 PR이 다루는 행을 갱신한다. 상태, PR 번호, 구현 파일, 요약 개수를 갱신한다. 새 항목은 해당 기능의 표에 새 행으로 추가한다.
- senpi와 텍스트·규칙을 비교한 내용은 [docs/senpi-parity.md](docs/senpi-parity.md)에 둔다. 상태가 `제외`인 행은 그 문서에 `skipped` 항목이 있어야 한다.

## 검사

```sh
bun test
bun run typecheck
```
