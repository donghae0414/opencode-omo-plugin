# ultrawork

프롬프트에 `ulw` 또는 `ultrawork`를 쓰면 에이전트가 senpi의 ultrawork 지시문을 받습니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 요약

- 사용자가 프롬프트에 `ulw` 또는 `ultrawork`를 입력하면, 에이전트는 senpi의 ultrawork 지시문을 숨은 메시지로 받습니다.
- 지시문은 번들 스킬 `ultrawork`의 본문입니다. [번들 스킬](../../skills/README.md)을 참고합니다.
- 이미 이 스킬을 로드한 세션은 짧은 리마인더만 받습니다.

## 동작

사용자가 입력한 프롬프트에 `ulw` 또는 `ultrawork`가 독립된 단어로 있으면, 플러그인은 에이전트에게 senpi의 ultrawork 지시문을 줍니다. 지시문은 에이전트에게 다음 일을 시킵니다.

- 맥락을 모읍니다.
- 목표와 자세한 todo를 등록합니다.
- 각 결과를 실제 화면이나 실제 경로에서 증명합니다.
- 검증한 단계마다 커밋합니다.

에이전트의 응답은 `ULTRAWORK MODE ENABLED!`로 시작합니다.

- 다음 경우에는 키워드가 지시문을 켜지 않습니다.
  - 키워드가 따옴표 안에 있습니다.
  - 키워드가 코드 스팬이나 코드 블록 안에 있습니다.
  - 키워드가 인용한 답글(`>`) 안에 있습니다.
  - 키워드가 URL 안에 있습니다.
  - 키워드가 이름이나 경로의 일부입니다(`mass-ulw`, `.omo/ulw/`, `ulw-plan.md`).
  - 키워드를 금지하는 문장입니다("do not use ulw", "avoid ulw").
- 지시문은 사용자 프롬프트 바로 앞의 숨은 메시지입니다. senpi와 같습니다. 플러그인은 지시문을 세션에 저장하지 않습니다. 플러그인은 세션의 요청마다 지시문을 다시 넣습니다.
- 세션의 첫 키워드는 전체 지시문을 받습니다. 다음 키워드는 짧은 리마인더만 받습니다. 지시문이 아직 맥락에 있기 때문입니다. 압축이 첫 키워드 프롬프트를 지우면, 다음 키워드가 전체 지시문을 다시 받습니다.
- 모든 모델이 같은 지시문을 받습니다. 플러그인은 senpi의 GPT용 지시문을 옮기지 않았습니다([docs/senpi-parity.md](../../docs/senpi-parity.md) 참고).
- 서브에이전트의 프롬프트는 지시문을 켜지 않습니다. 프롬프트에 키워드가 있어도 같습니다.
- 지시문이 있는 세션에서는, 작업을 추가하는 첫 `todo` 호출(`init` 또는 `append`)의 결과가 omo의 fan-out 리마인더도 받습니다. 리마인더는 목록 뒤의 별도 텍스트 블록입니다. 리마인더는 에이전트에게 다음 일을 시킵니다.
  - 작업의 크기를 정합니다.
  - 병렬 서브에이전트에 위임할지 정합니다.
  - 그 결정을 사용자에게 알립니다.

  다음 `todo` 결과는 이 리마인더를 받지 않습니다. 압축이 끝나거나 opencode 서버 재시작 뒤에는, 작업을 추가하는 다음 `todo` 호출이 리마인더를 다시 받습니다. omo와 같습니다. [todo](../todo/README.md)를 참고합니다.

## opencode에 맞춘 변경

지시문은 omo의 `task`, `task_send`, `task_output`, `task_cancel`로 위임합니다. 지시문은 senpi의 다른 도구 대신 opencode의 도구(`question`, 셸 `background`, Code Mode `execute`)를 씁니다. [docs/senpi-parity.md](../../docs/senpi-parity.md)에 바뀌거나 빠진 줄과 그 원문이 모두 있습니다.

지시문의 검증 게이트가 시작하는 리뷰어는 `gate-reviewer` 서브에이전트입니다. [gate-reviewer](../gate-reviewer/README.md)를 참고합니다.

## 관련 기능

- [스킬 포인터](../skill-pointers/README.md): 지시문 뒤에 `mass-ulw`, `ulw-plan`, `ulw-loop` 포인터를 넣습니다.
- [ulw_loop](../ulw-loop/README.md): ulw-loop 엔진 도구와 계속 진행 메시지입니다.
- [ulw-execute 계속 진행](../ulw-execute/README.md): 작성한 계획을 계속 실행합니다.
- [번들 스킬](../../skills/README.md): `ultrawork` 스킬과 다른 번들 스킬입니다.

## 설정

| 키 | 기본값 | 효과 |
|----|--------|------|
| `keyword_detector` | `{}` | omo의 `keyword_detector`와 같은 키를 씁니다. `{ "disabled_keywords": ["ultrawork"] }`는 ultrawork 키워드를 끕니다. `"ultrawork"`가 없는 `enabled_expansions` 목록도 키워드를 끕니다. |
| `keyword_detector.disabled_keywords` | `[]` | 문자열 목록입니다. `"ultrawork"`가 있으면 키워드를 끕니다. |
| `keyword_detector.enabled_expansions` | 없음 | 문자열 목록입니다. 설정하고 `"ultrawork"`가 없으면 키워드를 끕니다. |
| `todo_fanout_reminder` | `true` | `false`는 ultrawork 세션의 첫 todo 목록에 붙는 fan-out 리마인더만 끕니다(omo의 `omo-senpi-todo-fanout-reminder-disabled`). |

`keyword_detector`가 객체가 아니거나, 두 키 중 하나가 문자열 목록이 아니면, 플러그인은 서버 로그에 보고하고 키워드를 켠 상태로 둡니다(`src/options.ts`의 `readUltrawork`).

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다.
