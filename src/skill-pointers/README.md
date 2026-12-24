# 스킬 포인터

프롬프트에 `mass-ulw`, `ulw-plan`, `ulw-loop`를 쓰면 에이전트가 그 번들 스킬을 가리키는 omo의 숨은 포인터를 받습니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 동작

- 사용자가 프롬프트에 `mass-ulw`, `ulw-plan`, `ulw-loop`를 쓰면(예: `mass ulw`, `ulw plan`, `ulw-loop`), 에이전트는 그 [번들 스킬](../../skills/README.md)을 가리키는 omo의 숨은 포인터를 받습니다.
- 포인터는 사용자 메시지 바로 앞에 있습니다. [ultrawork 지시문](../ultrawork/README.md)이 있으면 포인터는 그 뒤에 옵니다.
- 포인터는 사용자가 스킬 실행을 요청할 때에만 스킬을 로드하라고 에이전트에게 요청합니다.
- 프롬프트가 `run mass ulw on ...`나 `mass ulw 돌려줘` 같은 요청으로 시작하면, 프롬프트는 omo의 구속력 있는 `mass-ulw` 모드 블록을 받습니다.
- 다음 이름은 무시합니다. omo와 같습니다.
  - 따옴표 안의 이름
  - 코드 안의 이름
  - 전달한 보고 안의 이름
  - 부정문 안의 이름
  - 더 긴 식별자의 일부인 이름
  - 경로 안의 이름
- 서브에이전트 세션은 포인터를 받지 않습니다.

## 설정

| 키 | 기본값 | 효과 |
|----|--------|------|
| `skill_pointers` | `true` | omo의 `omo-senpi-skill-pointers-disabled`입니다. `false`는 `mass-ulw`, `ulw-plan`, `ulw-loop` 스킬 포인터를 끕니다. ultrawork 지시문은 그대로 있습니다. |

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다.
