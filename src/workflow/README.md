# workflow

`workflow` 도구는 노드의 의존 그래프를 실행합니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 동작

- 각 노드는 서브에이전트 실행 하나입니다. 노드마다 자기 opencode 세션에서 실행합니다.
- 서로 의존하지 않는 노드는 동시에 실행합니다. 모델마다 최대 5개까지 실행합니다.
- 플러그인은 실행 기록을 디스크에 씁니다. 서버가 다시 시작해도 실행은 계속됩니다.
- 실행이 끝나거나 멈추면, 플러그인은 호출한 세션을 한 번 깨웁니다.
- 에이전트는 도구를 직접 호출할 수 있습니다. Code Mode `execute` 스크립트에서도 호출할 수 있습니다.
- `task` 자식도 같은 모델 슬롯을 씁니다. [task](../task/README.md)를 참고합니다.

## `action` 값

| `action` | 효과 |
|---|---|
| `start` | 정의(`definition`)로 실행을 만듭니다. 같은 `key`와 같은 정의이면 기존 실행을 다시 씁니다. |
| `attach` | 살아 있는 실행에 다시 연결합니다. |
| `snapshot` | 실행의 현재 상태를 읽습니다. |
| `wait` | 기본값으로 분리해서 기다립니다. 실행이 끝나거나 멈추면 세션을 한 번 깨웁니다. `detach=false`이면 끝날 때까지 막고 기다립니다. |
| `cancel` | 실행을 멈춥니다. |
| `retry` | 실패, 취소, 건너뜀 노드를 같은 실행에서 새로 시도합니다. 완료한 노드는 다시 실행하지 않습니다. 실행이 끝난 뒤에만 쓸 수 있습니다. |
| `send` | 노드 하나의 자식 세션에 메시지를 보냅니다. 실행 중인 자식은 그 자리에서 조정합니다. 끝난 자식은 문맥을 유지하고 다시 살립니다. 이어 갈 수 없는 자식은 `node_not_continuable`로 거부합니다. |
| `amend` | 같은 실행에 고친 정의를 냅니다. 바뀌지 않은 완료 노드는 결과를 다시 씁니다. 바뀌거나 추가된 노드와 그 의존 노드만 다시 실행합니다. |
| `guide` | 사용자가 멈춘 실행에서, 재개할 때 노드가 받을 안내를 추가, 수정, 삭제합니다. |
| `cancel_node` | 사용자가 멈춘 실행에서 노드 하나와 그 자식을 취소합니다. 실행은 멈춘 상태로 남습니다. |
| `resume` | 사용자가 멈춘 실행에서는 거부합니다. 멈춘 실행은 사용자의 Resume만 다시 시작합니다. |

정의의 노드마다 `id`, `prompt`가 있습니다. `category` 또는 `subagent_type` 중 하나를 씁니다. `label`은 선택입니다.

## `/dag` 명령

`/dag [run_id]` 명령은 읽기 전용입니다. 인자가 없으면 세션의 실행 목록을 보입니다. run id를 주면 그 실행의 wave를 보입니다. 실행이 살아 있는 동안 프롬프트 아래 상태 줄에 실행 한 줄이 나옵니다.

## 저장 위치

`task.state_dir`가 없으면, 실행 기록은 `~/.opencode-omo/agent/projects/<key>/senpi-task`에 있습니다. omo는 `~/.omo/agent`를 씁니다. 플러그인은 omo의 `OMO_CODING_AGENT_DIR`, `SENPI_CODING_AGENT_DIR`, `PI_CODING_AGENT_DIR`를 읽지 않습니다.

## 설정

| 키 | 기본값 | 효과 |
|---|---|---|
| `task.default_concurrency` | `5` | 모델마다 동시에 실행하는 노드와 `task` 자식의 수입니다. `0`은 제한 없음입니다. |
| `task.state_dir` | 없음 | 실행 기록 디렉터리입니다. 없으면 위의 저장 위치를 씁니다. |
| `task.dag.max_nodes_per_run` | `64` | 실행 하나의 최대 노드 수입니다. 노드 하나의 최대 의존 수이기도 합니다. 넘으면 정의를 거부합니다. |
| `task.dag.max_runs_per_session` | `16` | 세션 하나에서 동시에 활성인 최대 실행 수입니다. 넘으면 `start`를 거부합니다. |
| `task.dag.retention_days` | `7` | 끝난 실행을 이 일수 뒤에 지웁니다. 정리는 하루에 한 번 실행합니다. |
| `task.dag.subscriber_ring` | `1000` | 실행 이벤트 구독자에게 보관하는 이벤트 버퍼의 크기입니다. |
| `task.dag.heartbeat_ms` | `15000` | 플러그인은 이 값을 읽고 검사만 합니다. 지금 효과는 없습니다. |
| `task.dag.history_default_limit` | `256` | 이벤트 기록을 읽을 때 `limit`가 없으면 쓰는 개수입니다. |
| `task.dag.history_max_limit` | `1000` | 이벤트 기록을 한 번에 읽는 최대 개수입니다. |
| `task.dag.max_prompt_bytes` | `262144` | 노드 프롬프트 하나의 최대 바이트 수입니다. 넘으면 정의를 거부합니다. |

`task.dag.*` 값은 양의 정수입니다. 잘못된 값은 서버 로그에 보고하고 기본값을 씁니다. `task.max_depth`, `task.resume_children`, `agents`는 [task](../task/README.md)에 있습니다.

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다.
