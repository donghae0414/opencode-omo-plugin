# loop guard

에이전트가 같은 도구 호출을 반복하면 senpi의 loop guard 리마인더를 받습니다. 에이전트가 계속 반복하면 플러그인은 호출을 막고, 그다음 턴을 멈춥니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 동작

플러그인은 senpi의 loop guard처럼 각 세션의 최상위 도구 호출을 지켜봅니다. 기준값과 텍스트는 senpi와 같습니다.

- 다음 경우에 에이전트는 `<system-reminder>`를 steer 메시지로 받습니다. 같은 호출(같은 도구, 같은 인자)이 연속 3번 온 경우, 한 도구에 거의 같은 호출(인자 유사도 85% 이상)이 5번 온 경우, 2~6개 호출의 순환이 3번 반복된 경우입니다. TUI는 이 리마인더를 `◈ ⚠ Loop guard · identical calls ×3 (read)` 같은 알림 줄로 보여 줍니다. 커지는 패턴은 횟수가 두 배가 될 때만 다음 리마인더를 받습니다.
- 같은 호출 리마인더가 두 번 온 뒤에도, 다음 같은 호출은 실행됩니다. 그 뒤의 같은 호출은 각각 `Loop guard blocked repeated call <n> to <tool> ...`로 실패합니다. TUI에서 실패한 호출은 빨간 도구 행입니다. 행을 클릭하면 오류를 보여 줍니다. TUI의 기본 상세도(`low`)에서는 한 턴의 도구 호출을 `+ 10 reads, 1 tool` 같은 행 하나로 접습니다. 각 호출을 보려면 opencode 설정 디렉터리의 TUI 설정 파일 `cli.json`에서 `session.verbosity`를 `high`로, `session.grouping`을 `none`으로 정합니다.
- 세 번째로 막힌 호출에서 플러그인은 턴을 멈춥니다. senpi처럼 그 호출은 막은 이유 대신 `Operation aborted`로 실패합니다. TUI는 알림 줄 `◈ ! Loop guard · turn interrupted (read)`를 보여 줍니다. 세션이 유휴 상태가 되면 플러그인은 새 턴을 시작하는 복구 메시지를 보냅니다. 복구 메시지에는 알림 줄이 없습니다(senpi도 숨깁니다). 그래서 새 턴은 중단 줄 바로 아래에서 시작합니다. 중단된 턴이 끝날 때까지 그 세션의 다른 호출은 모두 `Operation aborted`로 실패하고, 횟수에 들어가지 않습니다. Code Mode 스크립트 안의 호출도 같습니다. senpi도 턴을 멈춘 뒤 배치의 나머지를 실행하지 않습니다.

한 응답에서 같은 `read` 병렬 호출 10개를 보낸 뒤의 TUI입니다(`bun run qa:tui-loop-guard`로 캡처했습니다).

| 리마인더(기본 상세도) | 막힌 호출, 오류 펼침(`verbosity: high`) | 복구 메시지 뒤의 새 턴 |
| --- | --- | --- |
| <img src="../../docs/images/loop-guard-reminder.png" alt="접힌 행 + 10 reads, 1 tool, 중단된 턴의 아래 줄, 알림 줄 Loop guard identical calls x3 (read)와 x6 (read)" width="300"> | <img src="../../docs/images/loop-guard-blocked.png" alt="Read loop.txt 행 10개. 실패한 행은 빨간색이고, 그중 두 행은 오류 Loop guard blocked repeated call 1과 2를 펼쳐 보여 줍니다. 그 뒤에 리마인더 줄과 Loop guard turn interrupted (read) 줄이 있습니다" width="300"> | <img src="../../docs/images/loop-guard-recovery.png" alt="Loop guard turn interrupted (read) 줄 바로 뒤의 새 턴: 응답 DONE과 턴의 아래 줄" width="300"> |

다른 호출이 오면 횟수를 다시 셉니다. 사용자의 다음 프롬프트는 세션의 기록을 지웁니다. Code Mode 스크립트 안의 호출은 세지 않습니다. Code Mode `execute` 호출 자체는 셉니다.

플러그인은 중첩된 `AGENTS.md` 파일을 `read` 결과에 추가하지 않습니다. opencode 2.5.1은 에이전트가 읽는 파일의 디렉터리에 있는 `AGENTS.md`(또는 `CLAUDE.md`)를 이미 별도 메시지로 불러옵니다.
