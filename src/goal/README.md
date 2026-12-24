# goal

에이전트는 목표가 정말 끝날 때까지 그 목표로 계속 일합니다. 사용자는 `/goal` 명령을 씁니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

<img src="../../docs/images/sidebar.png" alt="Goal 블록(Goal active와 목표)이 Todo 블록(활성 단계와 그 작업) 위에 있는 opencode 사이드바" width="404">

## 목표

에이전트는 도구 세 개를 받습니다.

- `create_goal`은 세션의 목표를 정합니다. 다른 목표가 아직 끝나지 않았으면 실패합니다. 최상위 세션에서만 동작합니다.
- `update_goal`은 상태를 `complete` 또는 `blocked`로 정합니다. `blocked`에는 이유가 필요합니다. 일시 정지와 재개는 사용자만 할 수 있습니다.
- `get_goal`은 현재 목표를 돌려줍니다.

사용자는 `/goal`을 씁니다.

| 명령 | 효과 |
|------|------|
| `/goal <objective>` | 목표를 정하고 그 목표로 일을 시작합니다 |
| `/goal pause` | 목표를 일시 정지합니다. 새 계속 진행 메시지는 시작하지 않습니다 |
| `/goal resume` | 일시 정지되거나 막힌 목표를 재개합니다 |
| `/goal clear` | 목표를 지웁니다 |

프롬프트 아래의 opencode 목표 표시기와 대화 상자는 이 목표, 그 상태, 그 이유를 보여 줍니다. 사이드바의 Goal 블록은 상태와 목표를 보여 줍니다. 일시 정지되거나 막힌 목표이면 멈춘 이유도 보여 줍니다.

| 활성 | 일시 정지 | 막힘 | 완료 |
| --- | --- | --- | --- |
| <img src="../../docs/images/goal-active.png" alt="Goal active" width="200"> | <img src="../../docs/images/goal-paused.png" alt="이유 Paused by the user가 있는 일시 정지된 목표" width="200"> | <img src="../../docs/images/goal-blocked.png" alt="이유 Waiting for the release key가 있는 막힌 목표" width="200"> | <img src="../../docs/images/goal-complete.png" alt="Goal complete" width="200"> |

### 계속 진행 규칙

목표가 활성이면, 에이전트는 유휴 상태가 될 때마다 senpi의 계속 진행 프롬프트를 받고 일을 계속합니다. GPT-6 Astra 모델은 senpi의 짧은 버전을 받습니다. 다음 경우에 목표는 막힘 상태가 되고 이유를 보여 줍니다.

- 아무것도 바뀌지 않은 라운드가 8번 이어진 경우
- 실제 도구 진행이 없는 라운드가 60번 이어진 경우

다음 경우에 목표는 일시 정지됩니다. 사용자가 턴을 중단한 경우(ESC), 세션이 실패한 경우, 서버가 다시 시작한 경우입니다. 연결된 TUI는 목표가 일시 정지되거나 막히면 토스트를 보여 줍니다.

### todo 게이트

todo가 하나라도 대기 중이거나 진행 중이면, `status: "complete"`인 `update_goal`을 거부합니다. `init`이나 `append` 뒤에 열린 작업이 남고 목표가 없거나 이미 완료이면, todo 결과 끝에 새 목표를 정하라는 리마인더가 붙습니다. `todo` 도구는 [todo README](../todo/README.md)에 있습니다.

### 목표가 없을 때의 리마인더(backstop)

목표가 없거나 완료이면, 열린 todo가 있고 사용자에게 질문하지 않고 끝나는 턴은 그 todo를 끝내라는 숨은 메시지 리마인더를 받습니다. 이 리마인더는 연속으로 최대 두 번 옵니다. 그 뒤에는 사용자가 경고 토스트 하나를 받습니다. 사용자가 메시지를 보내면 횟수를 다시 셉니다. 마지막 리마인더 때 열려 있던 작업이 닫혀도 횟수를 다시 셉니다. 리마인더를 끄려면 `backstop` 옵션을 `false`로 정합니다.

## 설정

| 키 | 기본값 | 효과 |
|----|--------|------|
| `backstop` | `true` | `false`이면 목표가 없을 때의 열린 todo 리마인더를 끕니다 |

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다.
