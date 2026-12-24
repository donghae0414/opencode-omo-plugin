# task

omo의 `task` 도구와 그 자식 세션을 다루는 `task_send`, `task_output`, `task_cancel` 도구입니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## `task`

- `task`는 omo의 `task` 도구입니다.
- 서브에이전트 하나(`prompt`) 또는 묶음(`tasks`)을 시작합니다. `category` 또는 `subagent_type`으로 대상을 고릅니다.
- `load_skills`, `name`, `task_summary`, `run_in_background`를 씁니다. `run_in_background`의 기본값은 `false`입니다. 이 값이면 결과를 기다립니다.
- 각 자식은 호출한 에이전트의 자식 세션입니다. 그래서 자식이 끝나면 opencode가 호출한 에이전트를 깨웁니다.
- 자식은 `workflow` 노드와 같은 모델 슬롯을 씁니다. [workflow](../workflow/README.md)를 참고합니다.
- `model`은 사용자 정의 에이전트에만 적용됩니다.
- 자식은 `task.max_depth` 안에서만 다른 자식을 시작할 수 있습니다.
- `task`의 설명 끝에는 omo의 에이전트와 카테고리 목록이 있습니다.
- 플러그인은 opencode의 `subagent` 도구를 없앱니다. 단, `task`가 `disabled_tools`에 있으면 없애지 않습니다.
- opencode의 `cancel` 도구는 세션의 백그라운드 작업용으로 남습니다. 그러나 `task` 자식은 거부합니다. `task` 자식에는 `task_cancel`을 씁니다.

## `task_send`, `task_output`, `task_cancel`

- 세 도구는 omo의 도구입니다. 호출한 에이전트 자신의 `task` 자식만 다룹니다. 자식은 task id 또는 이름으로 지정합니다.
- `task_send`는 실행 중인 자식을 조정합니다. 끝난 자식은 같은 세션에서 다시 살립니다. 취소된 자식과 잃어버린 자식은 다시 살리지 않습니다. plan-reviewer 자식은 모든 메시지를 거부합니다.
- `task_output`은 세 가지 중 하나를 돌려줍니다. 상태 보기, 자식 대화 기록의 마지막 줄(`tail`, 기본값 60줄), 전체 대화 기록(`full`)입니다. 각각 최대 30,000자입니다.
- `task_cancel`은 실행 중인 자식을 멈춥니다.
- 서버가 다시 시작하면, 실행 중에 끊긴 자식은 같은 세션에서 계속됩니다. 자식이 끝나면 호출한 에이전트를 깨웁니다.

## 명령과 TUI

- `/tasks [--all]` 명령은 세션의 task 목록을 보입니다. `--all`이면 모든 세션의 목록을 보입니다. 각 항목의 경로, 모드, 상태를 스크롤 패널에 보입니다.
- TUI 명령 `/task-kill`은 취소할 실행 중 task를 묻습니다. 다음에 확인을 묻고 취소합니다.
- 사이드바의 AGENTS 블록은 세션의 자식과 그 상태, 경과 시간을 보입니다. 행을 누르면 그 카드와 전체 대화 기록이 열립니다.

## 설정

| 키 | 기본값 | 효과 |
|---|---|---|
| `task.max_depth` | `1` | 가장 깊은 `task` 자식의 깊이입니다. 사용자의 최상위 세션이 시작한 자식이 깊이 1입니다. |
| `task.resume_children` | `true` | 서버가 다시 시작한 뒤 끊긴 `task` 자식을 계속합니다. |
| `task.default_concurrency` | `5` | 모델마다 동시에 실행하는 노드와 `task` 자식의 수입니다. `workflow`와 같이 씁니다. [workflow](../workflow/README.md)를 참고합니다. |
| `agents` | `{}` | omo의 `agents.<name>.allowed_subagents`와 `agents.<name>.max_depth`입니다. omo처럼 `task`가 그 에이전트를 시작할 때 적용됩니다. 에이전트 자신의 `allowed_subagents` 목록에 있는 이름은 어느 깊이에서도 시작할 수 있습니다. `max_depth`는 `task.max_depth`를 대신합니다. 다른 키는 보고하고 무시합니다. |

`task.state_dir`와 `task.dag.*`는 [workflow](../workflow/README.md)에 있습니다.

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다.
