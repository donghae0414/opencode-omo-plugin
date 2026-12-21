import type { Plugin } from "@opencode/plugin"
import { CATEGORIES, LEGACY_CATEGORY_ALIASES } from "../../category/definitions"
import { categoryPromptAppend } from "../../category/register"
import type { Settings } from "../../options"
import { evaluateInvocationGuard, PLAN_GATED_AGENT_NAMES, type SkillInvocationState } from "../../plan-gate/guard"
import { buildPlanReviewPrompt, PLAN_REVIEWER, resolvePlanReviewTarget } from "../../plan-gate/review-contract"
import { isBuiltinWorkflowAgent } from "../tool/dag-tool-target"
import type { OpencodeTaskManagerDeps } from "../adapter/types"

type Context = {
  readonly agent: Pick<Plugin.Context["agent"], "list">
  readonly session: Pick<Plugin.Context["session"], "get">
  readonly location: { readonly directory: string }
}

type RoutingPolicy = {
  readonly categories: Settings["categories"]
  readonly planStateFor: (sessionID: string) => Promise<SkillInvocationState>
}
const aliases: Readonly<Record<string, string>> = LEGACY_CATEGORY_ALIASES
const CATEGORY_NAMES = new Set(CATEGORIES.map((entry) => entry.name))

/**
 * omo planner의 `availableAgents`이다. primary와 hidden을 빼고 이름 순으로 둔다. category 에이전트도 뼈다. `task` 도구의 오류 목록과
 * 도구 설명의 `Available agents`가 같이 쓴다(`src/task/execute.ts`, `src/task/description.ts`).
 */
export function availableTaskAgents(agents: Readonly<Awaited<ReturnType<Context["agent"]["list"]>>["data"]>) {
  return agents.filter((entry) => entry.mode !== "primary" && !entry.hidden && !CATEGORY_NAMES.has(entry.id))
    .map((entry) => entry.id).toSorted((a, b) => a.localeCompare(b))
}

export function createWorkflowRoute(ctx: Context, policy: RoutingPolicy): OpencodeTaskManagerDeps["route"] {
  return async (spec) => {
    const category = spec.category === undefined ? undefined : Object.hasOwn(aliases, spec.category) ? aliases[spec.category] : spec.category
    const agent = category ?? spec.subagent_type
    if (agent === undefined) return { code: "unknown_target", message: "No workflow node target was provided." }
    const definition = category === undefined ? undefined : CATEGORIES.find((entry) => entry.name === category)
    const configured = category === undefined ? undefined : policy.categories[category]
    const agents = (await ctx.agent.list({ location: ctx.location })).data
    // category는 opencode 에이전트로도 등록된다. omo planner처럼 `subagent_type`이 category 이름이면 없는 대상이다(category의 모델과 덫붙임을 건너뛰지 않게).
    const resolved = agents.find((entry) => entry.id === agent && entry.mode !== "primary" && (category !== undefined || !CATEGORY_NAMES.has(entry.id)))
    if (resolved === undefined || (category !== undefined && (definition === undefined || configured?.disable))) {
      // omo planner의 `availableAgents`·`availableCategories`이다. `task` 도구가 omo 오류 문장과 목록을 만든다(`src/task/execute.ts`).
      return {
        code: "unknown_target", message: `Unknown workflow node target: ${agent}`,
        availableAgents: availableTaskAgents(agents),
        availableCategories: CATEGORIES.map((entry) => entry.name).filter((name) => policy.categories[name]?.disable !== true),
      }
    }
    const override = spec.model?.trim()
    if (override && isBuiltinWorkflowAgent(agent)) {
      return { code: "invalid_target", message: `A model override requires a custom agent, not ${agent}.` }
    }
    let prompt = spec.prompt
    if (PLAN_GATED_AGENT_NAMES.has(agent)) {
      const state = await policy.planStateFor(spec.parent_session_id)
      const guard = evaluateInvocationGuard(agent, state)
      if (guard.kind === "deny") return { code: "invalid_target", message: guard.message }
      if (agent === PLAN_REVIEWER) {
        const review = resolvePlanReviewTarget(prompt, state, ctx.location.directory)
        if (review.kind === "deny") return { code: "invalid_target", message: review.message }
        prompt = buildPlanReviewPrompt(review.path)
      }
    }
    if (definition !== undefined) prompt = `${prompt}\n\n${categoryPromptAppend(definition, configured)}`
    const model = override ? parseModel(override) : definition === undefined ? resolved.model : configured?.model
    if (override && model === undefined) return { code: "model_unavailable", message: `Expected provider/model, received ${override}.` }
    const inherited = model ?? (await ctx.session.get({ sessionID: spec.parent_session_id })).model
    return { agent, ...(inherited === undefined ? {} : { model: inherited }), prompt }
  }
}

function parseModel(value: string) {
  const index = value.indexOf("/")
  if (index < 1 || index === value.length - 1) return undefined
  return { providerID: value.slice(0, index), id: value.slice(index + 1) }
}
