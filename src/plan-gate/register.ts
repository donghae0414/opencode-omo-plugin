// omoa senpi-task tools/task/invocation-gate.ts(428ec99350)와 omo-senpi skill-invocation-tracker.ts의 훅 연결을 opencode로 옮겼다.
// 수정: senpi는 task 도구가 자식을 만들기 전에 게이트를 본다. opencode는 subagent 도구와 Code Mode 에이전트가 자식을 만들기 전에
// `permission.assert({ action: "subagent", resources: [agent.id] })`를 부른다. 그래서 `permission.evaluate` 훅 하나가 두 경로를 다 막는다.
// 게이트는 에이전트 이름으로만 정한다. 그래서 plan-consultant와 plan-reviewer를 아직 등록하지 않았어도 동작한다.

import type { Plugin } from "@opencode/plugin"
import type { SessionPrompt } from "@opencode/plugin/promise/session"
import type { Warn } from "../hooks.ts"
import { safeHook } from "../hooks.ts"
import { evaluateInvocationGuard } from "./guard.ts"
import { createPlanGateTracker } from "./tracker.ts"

type Context = Pick<Plugin.Context, "tool" | "event"> & {
  readonly session: Pick<Plugin.Context["session"], "hook" | "get">
  readonly permission: Pick<Plugin.Context["permission"], "hook">
}

const SUBAGENT_ACTION = "subagent"

/**
 * 사용자가 친 프롬프트이면 true이다. 자식 세션의 프롬프트는 부모가 쓴 텍스트이다. automation 프롬프트는 모델이 만든 automation도
 * 보낼 수 있다. goal 시작 메시지는 goal 템플릿이다. 그래서 셋은 세지 않는다.
 */
async function isUserPrompt(session: Context["session"], event: SessionPrompt) {
  if (event.metadata?.["automation"] !== undefined || event.metadata?.["source"] === "goal") return false
  return (await session.get({ sessionID: event.sessionID })).parentID === undefined
}

/** plan 게이트를 등록하고 세션별 상태를 돌려준다. ulw-execute는 `stateFor(...).planArtifactReferences()`로 계획을 고른다. */
export async function registerPlanGate(ctx: Context, warn: Warn) {
  const tracker = createPlanGateTracker()

  await ctx.session.hook("prompt", safeHook(warn, async (event) => {
    if (!(await isUserPrompt(ctx.session, event))) return
    tracker.observeUserPrompt(event.sessionID, {
      text: event.prompt.text,
      skills: (event.prompt.skills ?? []).map((skill) => skill.id),
    })
  }))
  await ctx.tool.hook("execute.after", (event) => {
    if (event.status === "completed") tracker.observeToolCall(event.sessionID, { tool: event.tool, input: event.input })
  })
  // 이 훅은 safeHook으로 감싸지 않는다. 판정은 순수 함수이고, 거부는 event를 바꿔서만 할 수 있다.
  await ctx.permission.hook("evaluate", (event) => {
    if (event.action !== SUBAGENT_ACTION || event.effect === "deny") return
    for (const agent of event.resources) {
      const verdict = evaluateInvocationGuard(agent, tracker.stateFor(event.sessionID))
      if (verdict.kind === "allow") continue
      event.effect = "deny"
      event.message = verdict.message
      return
    }
  })
  const events = ctx.event.subscribe({ types: ["session.deleted"] })
  void (async () => {
    for await (const event of events) tracker.forget(event.data.sessionID)
  })().catch(warn)
  return { stateFor: tracker.stateFor }
}
