// omo packages/senpi-task/src/tools/task/description.ts (oh-my-openagent 26b30fd7af)의 `buildTaskToolDescription` 머리 부분이다. 문장은 원문 그대로이다.
// 수정: 격리 실행 줄(`isolated runs a child ...`)은 뺐다(오너 결정 Q6). 끝의 에이전트·category 목록과 plan 에이전트 두 줄은 코어 `subagent`
// 도구를 끄는 다음 단계에서 넣는다. 그때까지 모델은 그 목록을 코어 `subagent` 도구의 `Available subagents:`에서 본다.
export const TASK_TOOL_DESCRIPTION = `Spawn one child task or fan out a batch.

Choose exactly one input form:
- Single: prompt
- Batch: tasks (one or more items); top-level target, model, and skills are inherited when an item omits them. An inherited model is rejected when the item's effective target is a category.

Each spawn MUST provide EITHER category OR subagent_type after inheritance. DO NOT provide both.
A subagent_type that names no loaded agent fails with unknown_target; a category name belongs in category, never in subagent_type.

Blank provider padding is normalized automatically; do not add filler values.
load_skills prepends named skills. run_in_background=true returns the task id at once and the child's result arrives later as a message; false blocks this turn until the child finishes.
run_in_background is batch-wide: set it once at the top level. An item-level copy must agree with the top-level value and every other item, or the call fails with invalid_arguments.
name is an optional stable handle. model is an explicit override for a custom agent named by subagent_type ONLY; a builtin agent (explore, librarian, plan-consultant, plan-reviewer, the reviewer agents) refuses it with agent_with_model because it runs on its designated chain (agents.<name>.models in omo.json).
NEVER combine model with category: a category-routed task always takes its model from omo.json (categories.<name>.models), so passing both fails with invalid_arguments.
task_send continues an existing child; task always spawns.
Prompts MUST be in English.`
