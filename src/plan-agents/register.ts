import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { curatedReadTools, registerCuratedAgent } from "../agents/curated.ts"
import { REMOTE_RESEARCH } from "../agents/remote-research.ts"
import { safeHook } from "../hooks.ts"
import type { Warn } from "../hooks.ts"
import { PLAN_GATED_AGENT_NAMES } from "../plan-gate/guard.ts"
import { PLAN_CONSULTANT, PLAN_CONSULTANT_DESCRIPTION, buildPlanConsultantPrompt } from "./plan-consultant.ts"
import { PLAN_REVIEWER, PLAN_REVIEWER_DESCRIPTION, PLAN_REVIEWER_PROMPT } from "./plan-reviewer.ts"

const SUBAGENT_TOOL = "subagent"

type AgentInfo = Awaited<ReturnType<Plugin.Context["agent"]["list"]>>["data"][number]

// omo `task` 도구 설명의 두 줄이다(senpi-task tools/task/description.ts). 첫 줄은 원문 그대로이고, 이름은 로드된 plan 에이전트에서 만든다.
// 둘째 줄은 도구 이름만 opencode에 맞추었다(ultrawork 지시문과 같은 대응): task_output -> 자동으로 오는 결과,
// task_cancel -> cancel, task_send -> sessionID로 subagent 다시 부르기.
export const planGatedLine = (names: readonly string[]) =>
  "Plan-gated agents (spawnable only after the user explicitly requests the ulw-plan workflow, a .omo/plans/*.md plan artifact was " +
  `touched in this session, and ulw-execute was never invoked): ${names.join(", ")}`
export const PLAN_REVIEWER_ONE_SHOT_LINE =
  "plan-reviewer is one-shot: spawn it, read its result when it arrives, optionally cancel it; calling subagent again with its " +
  "sessionID is always refused. The harness replaces the plan-reviewer spawn prompt with the canonical plan-review contract " +
  "(one .omo/plans/*.md path only) - any other prompt content is discarded, so pass the plan path and nothing else."

// opencode core util/wildcard.ts의 `match`와 같다. `*`는 아무 문자열, `?`는 한 문자이고, 끝의 " *"는 인자가 없는 경우도 받는다.
function wildcard(input: string, pattern: string) {
  let escaped = pattern.replaceAll("\\", "/").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
  if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?"
  return new RegExp("^" + escaped + "$", process.platform === "win32" ? "si" : "s").test(input.replaceAll("\\", "/"))
}

/**
 * 호출자가 부를 수 있는 plan 에이전트의 이름이다. omo처럼 실제로 로드된 에이전트만 센다. opencode core의 `subagent` 목록과
 * 같은 조건을 쓴다: 꺼진 에이전트(`disabled`, opencode가 목록에서 지운다)와 primary 에이전트는 빼고, 호출자 규칙이
 * `subagent`를 거부하면(마지막으로 일치한 규칙이 이긴다) 뺀다. 일반 목록에 보이는 에이전트(`hidden: false`)도 빼서 두 번 나오지 않게 한다.
 */
export function loadedPlanAgents(agents: readonly AgentInfo[], caller: string) {
  const selected = agents.find((agent) => agent.id === caller)
  if (selected === undefined) return []
  const denied = (id: string) =>
    selected.permissions.findLast((rule) => wildcard(SUBAGENT_TOOL, rule.action) && wildcard(id, rule.resource))?.effect === "deny"
  return [...PLAN_GATED_AGENT_NAMES].filter((id) => {
    const agent = agents.find((item) => item.id === id)
    return agent !== undefined && agent.mode !== "primary" && agent.hidden === true && !denied(id)
  })
}

/** 남은 plan 에이전트가 없으면 두 줄을 모두 빼고, plan-reviewer가 없으면 둘째 줄을 뺀다. */
export function planGatedLines(names: readonly string[]) {
  if (names.length === 0) return []
  return [planGatedLine(names), ...(names.includes(PLAN_REVIEWER) ? [PLAN_REVIEWER_ONE_SHOT_LINE] : [])]
}

type Context = Parameters<typeof registerCuratedAgent>[0] & {
  readonly agent: Pick<Plugin.Context["agent"], "transform" | "list">
  readonly location: { readonly directory: string }
  readonly session: Pick<Plugin.Context["session"], "hook">
}

/**
 * omo의 plan-consultant와 plan-reviewer를 큐레이션된 읽기 전용 서브에이전트로 등록한다. 호출 조건은 plan 게이트가 본다.
 * 모델을 두지 않는다. 그래서 opencode 설정의 `agents.<id>.model`이 있으면 그 모델, 없으면 호출한 에이전트의 모델로 실행한다.
 * 호출의 `model` 덮어쓰기도 opencode대로 받는다. omo처럼 일반 목록에 보이지 않도록 숨기고, 목록 뒤에 omo의 두 줄을 붙인다.
 *
 * opencode는 숨기지 않은 서브에이전트를 같은 훅에서 `Available subagents:` 목록으로 붙인다. 플러그인 훅은 그 뒤에 실행되므로
 * 두 줄은 목록 뒤에 온다(E2E E83). 훅은 요청마다 에이전트 목록을 다시 읽는다(E2E E84). `subagent` 도구가 없는 에이전트
 * (큐레이션 에이전트 등)에는 붙이지 않는다.
 */
export async function registerPlanAgents(ctx: Context, lspTools: readonly string[], research: boolean, warn: Warn) {
  const tools = curatedReadTools(lspTools, research ? REMOTE_RESEARCH : undefined)
  const agents = [
    [PLAN_CONSULTANT, PLAN_CONSULTANT_DESCRIPTION, buildPlanConsultantPrompt(research)],
    [PLAN_REVIEWER, PLAN_REVIEWER_DESCRIPTION, PLAN_REVIEWER_PROMPT],
  ] as const
  for (const [id, description, system] of agents) {
    await registerCuratedAgent(ctx, {
      id,
      tools,
      configure(item) {
        item.description = description
        item.system = system
        item.mode = "subagent"
        item.hidden = true
      },
    })
  }
  const append = safeHook(warn, async (event: Pick<SessionContext, "agent" | "tools">) => {
    const tool = event.tools[SUBAGENT_TOOL]
    if (tool === undefined) return
    const { data } = await ctx.agent.list({ location: { directory: ctx.location.directory } })
    const lines = planGatedLines(loadedPlanAgents(data, event.agent))
    if (lines.length > 0) tool.description = [tool.description, "", ...lines].join("\n")
  })
  await ctx.session.hook("context", append)
  await ctx.session.hook("compaction", append)
  await ctx.session.hook("generate", append)
}
