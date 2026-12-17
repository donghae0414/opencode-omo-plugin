// omo packages/senpi-task/src/tools/task/validation.ts (oh-my-openagent 26b30fd7af)에서 노드 대상 판정을 옮겼다.
import { CATEGORIES, LEGACY_CATEGORY_ALIASES } from "../../category/definitions"
import { CURATED_READONLY_AGENT_NAMES } from "../engine/agents/builtin/index"
import type { TaskTargetErrorCode } from "../engine/tools/task/validation"

const BUILTINS = new Set(["build", "plan", "general", "gate-reviewer", ...CURATED_READONLY_AGENT_NAMES,
  ...CATEGORIES.map(({ name }) => name), ...Object.keys(LEGACY_CATEGORY_ALIASES)])

export function isBuiltinWorkflowAgent(agent: string): boolean {
  return BUILTINS.has(agent)
}

type TargetInput = { readonly category?: string; readonly subagent_type?: string; readonly model?: string }
type TaskTargetSelection =
  | { readonly kind: "category"; readonly category: string }
  | { readonly kind: "subagent_type"; readonly subagentType: string }
  | { readonly kind: "error"; readonly error: { readonly code: TaskTargetErrorCode; readonly message: string } }

const BOTH_TARGETS_MESSAGE = "Provide EITHER category OR subagent_type, not both. Remove one and retry."

const CATEGORY_WITH_MODEL_MESSAGE =
  "Provide EITHER category OR model, never both. A category-routed task always takes its model from the omo.json category config; a call-site model override would silently bypass that routing. Remove model and retry, or configure categories.<name>.model or categories.<name>.models in omo.json."

function agentWithModelMessage(agent: string): string {
  return `agent_with_model: "${agent}" is a builtin agent that runs on its designated model chain; a call-site model would replace that chain. Change it with agents.${agent}.model or agents.${agent}.models in omo.json. Remove model and retry.`
}

const NO_TARGET_MESSAGE =
  'You MUST provide EITHER category OR subagent_type. Omitting BOTH will FAIL. Example: task(category="quick", prompt="...") or task(subagent_type="plan-reviewer", prompt="...").'

function present(value: string | undefined): value is string {
  return value !== undefined && value.trim().length > 0
}

// category XOR subagent_type: both or neither is a typed tool error. Wording ports the omo
// delegate-task tool-description contract so the model sees the same guidance it does in OpenCode.
export function validateTaskTarget(params: TargetInput): TaskTargetSelection {
  const hasCategory = present(params.category)
  const hasSubagent = present(params.subagent_type)
  if (hasCategory && hasSubagent) {
    return { kind: "error", error: { code: "both_targets", message: BOTH_TARGETS_MESSAGE } }
  }
  if (hasCategory && present(params.model)) {
    return { kind: "error", error: { code: "category_with_model", message: CATEGORY_WITH_MODEL_MESSAGE } }
  }
  // Root cause (#14367): resolveAgent lets a call-site model replace an agent's chain outright, and
  // every builtin agent has a designated chain or category route. Scope: builtin names only, so a
  // custom omo.json agent keeps the explicit-model spawn.
  if (hasSubagent && present(params.model)) {
    const agent = params.subagent_type.trim()
    if (isBuiltinWorkflowAgent(agent)) {
      return { kind: "error", error: { code: "agent_with_model", message: agentWithModelMessage(agent) } }
    }
  }
  if (present(params.category)) {
    // Canonicalized at the spawn boundary so the task record, telemetry, and renderers all carry the
    // name that actually ran. A user category keeping a retired name was already renamed at config load.
    return { kind: "category", category: params.category.trim() }
  }
  if (present(params.subagent_type)) {
    return { kind: "subagent_type", subagentType: params.subagent_type.trim() }
  }
  return { kind: "error", error: { code: "no_target", message: NO_TARGET_MESSAGE } }
}

