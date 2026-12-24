# ulw-execute 계속 진행

작성한 계획에 남은 작업이 있으면, 턴이 끝날 때 omo의 ulw-execute 계속 진행 메시지를 보냅니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 동작

- 계속 진행 메시지를 보내는 조건은 다음과 같습니다.
  - 턴이 끝납니다.
  - 세션에 `.opencode-omo/boulder.json`의 `active` 또는 `paused` 작업이 있습니다. 세션 키는 `opencode:<session>`입니다.
  - 그 작업의 계획에 최상위 체크박스가 있습니다.
- 메시지에는 계획, 남은 개수, 다음 작업이 있습니다.
- 연속으로 최대 8번 보냅니다.
- 바뀌지 않은 작업은 건너뜁니다.
- 세션의 `task` 자식 세션이 실행 중이면 보내지 않습니다.
- 사용자 프롬프트는 횟수를 다시 0으로 합니다.
- 세션이 실행 중일 때 사용자가 보낸 프롬프트는 omo의 `<omo-senpi-ulw-execute>` 리마인더를 받습니다.
- 이 작업이 이어지는 동안에는 [ulw-loop](../ulw-loop/README.md) 계속 진행 메시지가 꺼집니다.

`.opencode-omo/boulder.json`은 번들 스킬 `ulw-execute`가 씁니다. 사용자는 `/ulw-execute [plan-name]` 명령으로 스킬을 시작할 수 있습니다. [번들 스킬](../../skills/README.md)을 참고합니다.

## 설정

| 키 | 기본값 | 효과 |
|----|--------|------|
| `ulw_execute` | `true` | omo의 `omo-senpi-ulw-execute-continuation-disabled`입니다. `false`는 ulw-execute 계속 진행 메시지와 ulw-execute 프롬프트 리마인더를 끕니다. |

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다.
