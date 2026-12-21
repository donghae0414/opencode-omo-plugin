// omo packages/senpi-task/src/tools/task/description.ts (oh-my-openagent 26b30fd7af)의 `buildTaskToolDescription`이다. 문장은 원문 그대로이다.
// 수정:
// - 격리 실행 줄(`isolated runs a child ...`)은 뺐다(오너 결정 Q6).
// - 에이전트 목록은 opencode 에이전트 목록에서 만든다(`availableTaskAgents`, 라우터의 오류 목록과 같다). 호출한 에이전트의 규칙이
//   `subagent`를 거부하는 에이전트는 뺀다(opencode 권한 규칙, omo에는 없다).
// - plan 에이전트 두 줄은 남은 plan 에이전트가 있을 때만 넣고, one-shot 줄은 plan-reviewer가 남아 있을 때만 넣는다(오너 결정, E84).
// - category 목록에 모델 게이트 표시(`(requires ...)`)가 없다. 이 플러그인에는 모델 게이트가 없다(docs/senpi-parity.md).
import type { Plugin } from "@opencode/plugin"
import { CATEGORIES } from "../category/definitions"
import type { CategorySettings } from "../options"
import { PLAN_GATED_AGENT_NAMES } from "../plan-gate/guard"
import { PLAN_REVIEWER } from "../plan-gate/review-contract"
import { availableTaskAgents } from "../workflow/runtime/opencode-route"

type AgentInfo = Awaited<ReturnType<Plugin.Context["agent"]["list"]>>["data"][number]

const SUBAGENT_ACTION = "subagent"

const TASK_TOOL_RULES = `Spawn one child task or fan out a batch.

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

export const planGatedLine = (names: readonly string[]) =>
  `  Plan-gated agents (spawnable only after the user explicitly requests the ulw-plan workflow, a .opencode-omo/plans/*.md plan artifact was touched in this session, and ulw-execute was never invoked): ${names.join(", ")}`
export const PLAN_REVIEWER_ONE_SHOT_LINE =
  "  plan-reviewer is one-shot: spawn it, read task_output, optionally task_cancel; task_send is always refused. The harness replaces the plan-reviewer spawn prompt with the canonical plan-review contract (one .opencode-omo/plans/*.md path only) - any other prompt content is discarded, so pass the plan path and nothing else."

// opencode core util/wildcard.ts의 `match`와 같다. `*`는 아무 문자열, `?`는 한 문자이고, 끝의 " *"는 인자가 없는 경우도 받는다.
function wildcard(input: string, pattern: string) {
  let escaped = pattern.replaceAll("\\", "/").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
  if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?"
  return new RegExp("^" + escaped + "$", process.platform === "win32" ? "si" : "s").test(input.replaceAll("\\", "/"))
}

/**
 * `task` 도구 설명의 에이전트 이름이다. 일반 에이전트는 라우터가 받는 에이전트(primary, hidden, category 에이전트 제외)이고, omo처럼
 * plan 에이전트는 일반 목록에서 빼서 따로 둔다. plan 에이전트는 로드되고(opencode는 꺼진 에이전트를 목록에서 지운다) primary가 아닌 것만 센다.
 * 호출한 에이전트의 규칙이 `subagent`로 그 에이전트를 거부하면(마지막으로 일치한 규칙이 이긴다) 두 목록 모두에서 뺀다.
 */
export function taskAgentNames(agents: readonly AgentInfo[], caller: string) {
  const selected = agents.find((agent) => agent.id === caller)
  const denied = (id: string) =>
    selected?.permissions.findLast((rule) => wildcard(SUBAGENT_ACTION, rule.action) && wildcard(id, rule.resource))?.effect === "deny"
  const plain = availableTaskAgents(agents).filter((id) => !PLAN_GATED_AGENT_NAMES.has(id) && !denied(id))
  const gated = [...PLAN_GATED_AGENT_NAMES].toSorted()
    .filter((id) => agents.some((agent) => agent.id === id && agent.mode !== "primary") && !denied(id))
  return { plain, gated }
}

/** omo `renderCategoryList`이다. 꺼진 category는 빼고, 설정의 `description`이 senpi 설명을 바꾼다. 이름 순이다. */
function renderCategoryList(settings: Readonly<Record<string, CategorySettings>>) {
  const entries = CATEGORIES.filter((category) => settings[category.name]?.disable !== true)
    .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  if (entries.length === 0) return "  (none configured)"
  return entries.map((category) => {
    const line = `  - ${category.name}: ${settings[category.name]?.description ?? category.description}`
    const guidance = category.callerGuidance?.replaceAll("\n", "\n    ")
    return guidance ? `${line}\n    ${guidance}` : line
  }).join("\n")
}

/** omo `buildTaskToolDescription`이다. 규칙이 먼저이고, 에이전트와 category 목록이 끝에 온다. */
export function buildTaskToolDescription(names: { readonly plain: readonly string[]; readonly gated: readonly string[] },
  categories: Readonly<Record<string, CategorySettings>>) {
  const gatedLines = names.gated.length === 0 ? "" :
    `\n${planGatedLine(names.gated)}${names.gated.includes(PLAN_REVIEWER) ? `\n${PLAN_REVIEWER_ONE_SHOT_LINE}` : ""}`
  return `${TASK_TOOL_RULES}

- subagent_type invokes a loaded agent directly. Available agents: ${names.plain.join(", ") || "none loaded"}${gatedLines}
- category routes to the category worker. Available categories:
${renderCategoryList(categories)}`
}

/** 도구를 등록할 때의 설명이다. 요청마다 `context` 훅이 그때의 에이전트 목록으로 다시 만든다(`src/task/register.ts`). */
export const TASK_TOOL_DESCRIPTION = TASK_TOOL_RULES
