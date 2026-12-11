# AGENTS.md

## 문체

문서와 코드 주석은 ASD-STE100(Simplified Technical English)의 스타일을 따라 한국어로 쓴다. README.md만 영어로 쓰고, 같은 스타일을 따른다.

## 하네스 현황

- [docs/harness-status.md](docs/harness-status.md)에는 모든 하네스 항목과 그 상태가 있다. 한 행은 항목 하나(훅, 서브에이전트, 도구, 명령, 옵션, TUI 조각, 스킬 중 하나)이다. 다음 항목을 고르기 전에 이 문서를 읽는다.
- PR마다 그 PR이 다루는 행을 갱신한다. 상태, PR 번호, 구현 파일, 요약 개수를 갱신한다. 새 항목은 해당 기능의 표에 새 행으로 추가한다.
- senpi와 텍스트·규칙을 비교한 내용은 [docs/senpi-parity.md](docs/senpi-parity.md)에 둔다. 상태가 `제외`인 행은 그 문서에 `skipped` 항목이 있어야 한다.

## 상태 저장 규칙

상태는 다음 세 곳 중 한 곳에만 둔다.

1. 에이전트가 읽거나 고치는 작업 상태(계획, 기록, loop 상태)는 omo처럼 `.omo/` 아래의 파일에 둔다.
2. 요청이 끝난 뒤에도 남아야 하는 플러그인 내부 상태는 `ctx.storage`의 `"<기능>:<sessionID>"` 키에 둔다. 예: `src/goal/store.ts`의 `goal:<sessionID>`.
3. 대화에서 도출할 수 있는 것은 요청마다 메시지 기록에서 다시 도출한다. 이 값을 메모리의 Map 등에 두지 않는다. 예: `src/ultrawork/inject.ts`, `src/todo/fanout-reminder.ts`.

## 검사

```sh
bun test
bun run typecheck
```
