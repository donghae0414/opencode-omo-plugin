# AGENTS.md

## 문체

문서와 코드 주석은 ASD-STE100(Simplified Technical English)의 스타일을 따라 한국어로 쓴다. README.md와 기능별 README도 ASD-STE100 스타일의 한국어(합니다체)로 쓴다. `qa/` 아래 QA 스크립트의 주석도 같은 규칙에 따라 한국어로 쓴다.

## 하네스 현황

- [docs/harness-status.md](docs/harness-status.md)에는 모든 하네스 항목과 그 상태가 있다. 한 행은 항목 하나(훅, 서브에이전트, 도구, 명령, 옵션, TUI 조각, 스킬 중 하나)이다. 다음 항목을 고르기 전에 이 문서를 읽는다.
- PR마다 그 PR이 다루는 행을 갱신한다. 상태, PR 번호, 구현 파일, 요약 개수를 갱신한다. 새 항목은 해당 기능의 표에 새 행으로 추가한다.
- senpi와 텍스트·규칙을 비교한 내용은 [docs/senpi-parity.md](docs/senpi-parity.md)에 둔다. 상태가 `제외`인 행은 그 문서에 `skipped` 항목이 있어야 한다.

## 상태 저장 규칙

상태는 omo에서 그 상태가 사는 기간과 같게 둔다.

1. 에이전트가 읽거나 고치는 작업 상태(계획, 기록, loop 상태)는 `.opencode-omo/` 아래의 파일에 둔다. omo는 같은 상태를 `.omo/`에 둔다. 플러그인은 프로젝트의 `.omo/`를 읽거나 쓰지 않는다. 이 규칙은 플러그인이 실행 중에 쓰는 상태에 적용한다. 이 저장소를 개발하는 omo의 파일(`.omo/plans/`, `.omo/rules/`, `qa/e2e.ts`의 `.omo/evidence/e2e/` 기록)은 `.omo/`에 그대로 둔다. 예외: 규칙 주입(`src/rules/`)은 omo처럼 사용자가 쓴 규칙 파일 `.omo/rules/`와 `~/.omo/rules/`를 읽는다. 이 파일은 상태가 아니고 설정이다. 플러그인은 이 폴더를 읽기만 하고 쓰지 않는다.
2. 서버를 다시 시작해도 남아야 하는 플러그인 상태는 `ctx.storage`의 `"<기능>:<sessionID>"` 키에 둔다. 예: `src/goal/store.ts`의 `goal:<sessionID>`, `src/todo/first-turn.ts`의 첫 턴 리마인더 무장 기록 `first-turn:<sessionID>`(senpi는 이 리마인더를 세션 기록에 남긴다).
3. omo가 메모리에 두는 상태(재시작하면 사라지는 상태)는 같은 방식으로 메모리의 Map이나 Set에 sessionID 키로 둔다. omo가 지우는 시점(압축 등)에 같이 지운다. 예: `src/todo/fanout-reminder.ts`의 todo fan-out 리마인더 "이미 줬음" 기록.
4. 대화에서 바로 도출할 수 있는 값은 따로 저장하지 않는다. 요청마다 메시지 기록에서 다시 도출한다. 예: `src/ultrawork/inject.ts`의 ultrawork 무장 여부.

omo에 대응하는 상태가 없는 처리 순서·캐시용 메모리 상태(예: `src/goal/store.ts`의 `tails` Map)는 규칙 1~4에 해당하지 않는다.

## 검사

```sh
bun test
bun run typecheck
```
