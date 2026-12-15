// omoa senpi-task tools/task/invocation-gate.ts(428ec99350)와 omo-senpi skill-invocation-tracker.ts의 훅 연결을 opencode로 옮겼다.
// 수정: senpi는 task 도구가 자식을 만들기 전에 게이트를 본다. opencode는 subagent 도구와 Code Mode 에이전트가 자식을 만들기 전에
// `permission.assert({ action: "subagent", resources: [agent.id] })`를 부른다. 그래서 `permission.evaluate` 훅 하나가 두 경로를 다 막는다.
// 게이트는 에이전트 이름으로만 정한다. 그래서 plan-consultant와 plan-reviewer를 아직 등록하지 않았어도 동작한다.

import type { Plugin } from "@opencode/plugin"
import type { SessionPrompt } from "@opencode/plugin/promise/session"
import type { Warn } from "../hooks.ts"
import { safeHook } from "../hooks.ts"
import { isUserTopLevelSession } from "../internal-session.ts"
import { PLAN_GATED_AGENT_NAMES, evaluateInvocationGuard } from "./guard.ts"
import { createPlanGateTracker } from "./tracker.ts"

type Context = Pick<Plugin.Context, "tool" | "event" | "storage"> & {
  readonly session: Pick<Plugin.Context["session"], "hook" | "get">
  readonly permission: Pick<Plugin.Context["permission"], "hook">
}

const SUBAGENT_ACTION = "subagent"
// opencode core `packages/core/src/session/error.ts`의 `NotFoundError` 태그이다. `SessionNotFoundError`는 HTTP 응답에만 쓰는
// protocol 오류이다. 플러그인의 `session.get`은 core `Session.get`을 바로 부르므로 core 오류를 그대로 받는다.
const SESSION_NOT_FOUND = "Session.NotFoundError"

/**
 * 세션이 지워졌으면 true이다. opencode `session.get`은 없는 세션에 `_tag`가 `Session.NotFoundError`인 오류를 낸다.
 * 다른 오류는 warn으로 보내고 false를 돌려준다. 그래서 살아 있는 세션의 상태는 지우지 않는다.
 */
async function isSessionGone(session: Context["session"], sessionID: string, warn: Warn) {
  try {
    await session.get({ sessionID })
    return false
  } catch (error) { // no-excuse-ok: catch -- a missing session is the expected answer, other errors go to warn
    if (error instanceof Error && "_tag" in error && error._tag === SESSION_NOT_FOUND) return true
    await warn(error)
    return false
  }
}

/**
 * 사용자가 친 프롬프트이면 true이다. 자식 세션의 프롬프트는 부모가 쓴 텍스트이다. automation 프롬프트는 모델이 만든 automation도
 * 보낼 수 있다. goal 시작 메시지는 goal 템플릿이다. 그래서 셋은 세지 않는다.
 */
async function isUserPrompt(session: Context["session"], event: SessionPrompt) {
  if (event.metadata?.["automation"] !== undefined || event.metadata?.["source"] === "goal") return false
  return isUserTopLevelSession(await session.get({ sessionID: event.sessionID }))
}

/**
 * plan 게이트를 등록하고 세션별 상태를 돌려준다. ulw-execute는 `stateFor(...).planArtifactReferences()`로 계획을 고른다.
 * `swept`는 시작할 때 하는 키 정리가 끝나면 풀린다.
 */
export async function registerPlanGate(ctx: Context, warn: Warn) {
  const tracker = createPlanGateTracker(ctx.storage)

  await ctx.session.hook("prompt", safeHook(warn, async (event) => {
    if (!(await isUserPrompt(ctx.session, event))) return
    await tracker.observeUserPrompt(event.sessionID, {
      text: event.prompt.text,
      skills: (event.prompt.skills ?? []).map((skill) => skill.id),
    })
  }))
  await ctx.tool.hook("execute.after", safeHook(warn, async (event) => {
    if (event.status === "completed") await tracker.observeToolCall(event.sessionID, { tool: event.tool, input: event.input })
  }))
  // 이 훅은 safeHook으로 감싸지 않는다. 상태를 읽지 못하면 오류가 권한 확인을 실패시킨다. 그래서 게이트는 닫힌 쪽으로 간다.
  await ctx.permission.hook("evaluate", async (event) => {
    if (event.action !== SUBAGENT_ACTION || event.effect === "deny") return
    const gated = event.resources.filter((agent) => PLAN_GATED_AGENT_NAMES.has(agent))
    if (gated.length === 0) return
    const state = await tracker.stateFor(event.sessionID)
    for (const agent of gated) {
      const verdict = evaluateInvocationGuard(agent, state)
      if (verdict.kind === "allow") continue
      event.effect = "deny"
      event.message = verdict.message
      return
    }
  })
  const events = ctx.event.subscribe({ types: ["session.deleted"] })
  // 이벤트마다 오류를 따로 받는다. 그래서 키 하나를 지우지 못해도 다음 세션의 키는 지운다.
  const forget = safeHook(warn, (sessionID: string) => tracker.forget(sessionID))
  void safeHook(warn, async () => { for await (const event of events) await forget(event.data.sessionID) })()
  // 서버가 꺼져 있을 때 지운 세션의 키는 시작할 때 지운다. 플러그인 설정을 기다리게 하지 않는다.
  const swept = safeHook(warn, () => tracker.sweep((sessionID) => isSessionGone(ctx.session, sessionID, warn)))()
  return { stateFor: tracker.stateFor, swept }
}
