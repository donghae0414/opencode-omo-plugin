// omoa senpi-task tools/task/invocation-gate.ts(428ec99350)와 omo-senpi skill-invocation-tracker.ts의 훅 연결을 opencode로 옮겼다.
// 수정: senpi는 task 도구가 자식을 만들기 전에 게이트를 본다. opencode는 subagent 도구와 Code Mode 에이전트가 자식을 만들기 전에
// `permission.assert({ action: "subagent", resources: [agent.id] })`를 부른다. 그래서 `permission.evaluate` 훅 하나가 두 경로를 다 막는다.
// 게이트는 에이전트 이름으로만 정한다. 그래서 plan-consultant와 plan-reviewer를 아직 등록하지 않았어도 동작한다.
// omoa senpi-task tools/task/spawn-policy.ts(5579848571)의 plan-reviewer 호출 정책(게이트 먼저, 다음 프롬프트 계약)과
// steering/engine-policy.ts의 one-shot 거부(task_send)도 여기서 opencode 훅으로 연결한다.
// 수정: opencode `subagent` 도구의 `execute.before` 훅은 `permission.assert`보다 먼저 실행된다. 그래서 이 훅이 게이트를 먼저 판정하고,
// 다음에 계약을 본다. senpi `task_send`는 opencode에서 `sessionID`를 준 `subagent` 호출이다. Code Mode 에이전트는 이 훅을 거치지 않는다.
// 그래서 plan-reviewer 자식에 온 Code Mode frame 프롬프트(첫 프롬프트, 실패 뒤 재시도, frame으로 오는 `ask()`)는 모델 요청에서
// frame 줄을 두고 `Task:` 뒤의 본문만 표준 문장으로 바꾼다. 표준 문장은 omo spawn처럼 자식마다 한 번만 정한다. 자식의 첫 frame
// 프롬프트를 볼 때 정하고 `ctx.storage`의 `plan-review:<sessionID>`에 둔다. 그래서 부모가 뒤에 다른 계획을 건드려도 경로가 바뀌지 않는다. 저장 기록은 바꾸지 않는다. opencode는 기록의 frame 프롬프트를 자기 `task`와
// 비교해서 시도를 세므로, 기록을 바꾸면 재시도가 끝나지 않는다(E2E E86, 오너 결정). 이 경로는 자식이 이미 있어서 거부하지 못하고,
// 계약이 거부하면 거부 메시지를 본문으로 넣는다(오너 결정). Code Mode `agent.start()` + `ask()`의 후속 프롬프트는 막지 않는다(오너 결정).

import type { Plugin } from "@opencode/plugin"
import type { SessionContext, SessionPrompt } from "@opencode/plugin/promise/session"
import type { Warn } from "../hooks.ts"
import { safeHook } from "../hooks.ts"
import { SPAWN_LINE } from "../category/register.ts"
import { isUserTopLevelSession } from "../internal-session.ts"
import { PLAN_GATED_AGENT_NAMES, evaluateInvocationGuard } from "./guard.ts"
import type { SkillInvocationState } from "./guard.ts"
import { PLAN_REVIEWER, PLAN_REVIEWER_SEND_DENIAL, buildPlanReviewPrompt, resolvePlanReviewTarget } from "./review-contract.ts"
import { createPlanGateTracker } from "./tracker.ts"

type Context = Pick<Plugin.Context, "tool" | "event" | "storage"> & {
  readonly session: Pick<Plugin.Context["session"], "hook" | "get" | "context">
  readonly permission: Pick<Plugin.Context["permission"], "hook">
  readonly location: { readonly directory: string }
}

const SUBAGENT_ACTION = "subagent"
// opencode core `tool/plugin/codemode-agents.ts`의 `frame`이 Code Mode 자식의 프롬프트 맨 앞에 두는 문장이다.
const CODEMODE_FRAME_LINE = "You are a subagent started by a Code Mode script."
// 같은 `frame`에서 호출자 프롬프트 바로 앞에 오는 줄이다.
const CODEMODE_TASK_MARKER = "\nTask:\n"
// Code Mode plan-reviewer 자식에 고정한 계약 텍스트의 키 접두사이다. 키는 `plan-review:<자식 sessionID>`이다.
const REVIEW_KEY_PREFIX = "plan-review:"

/** Code Mode frame 프롬프트이면 frame 부분(`Task:` 줄까지)과 호출자 본문을 돌려준다. */
function splitFrame(text: string) {
  if (!text.startsWith(CODEMODE_FRAME_LINE)) return undefined
  const marker = text.indexOf(CODEMODE_TASK_MARKER)
  if (marker === -1) return undefined
  const frame = text.slice(0, marker + CODEMODE_TASK_MARKER.length)
  return { frame, task: text.slice(frame.length) }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

/** 계약을 적용한 프롬프트 텍스트이다. 계약이 거부하면 거부 메시지이다. */
function contractText(callerPrompt: string, state: SkillInvocationState, directory: string) {
  const target = resolvePlanReviewTarget(callerPrompt, state, directory)
  return target.kind === "deny" ? { denied: true, text: target.message } : { denied: false, text: buildPlanReviewPrompt(target.path) }
}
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
 * plan 게이트와 plan-reviewer 호출 정책을 등록하고 세션별 상태를 돌려준다. `planArtifactReferences()`는 plan-reviewer 계약이
 * 경로 없는 호출의 계획을 고를 때만 쓴다. ulw-execute는 이 상태로 계획을 고르지 않는다(.omo/plans 목록, 인자, Boulder로 고른다).
 * `swept`는 시작할 때 하는 키 정리가 끝나면 풀린다.
 */
export async function registerPlanGate(ctx: Context, warn: Warn) {
  const tracker = createPlanGateTracker(ctx.storage)
  /**
   * Code Mode plan-reviewer 자식의 계약 텍스트이다. 저장한 값이 있으면 그 값이다. 없으면 `callerTask`와 부모의 지금 상태로 정하고 저장한다.
   * 보통 자식의 첫 frame 프롬프트에서 `prompt` 훅이 정한다. 저장 값이 없는 자식(이 기능 전에 만든 자식)은 첫 요청에서 정한다.
   */
  const pinnedContract = async (sessionID: string, parentID: string, callerTask: string) => {
    const key = REVIEW_KEY_PREFIX + sessionID
    const stored = await ctx.storage.get(key)
    if (typeof stored === "string") return stored
    const text = contractText(callerTask, await tracker.stateFor(parentID), ctx.location.directory).text
    await ctx.storage.set(key, text)
    return text
  }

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
  // 이 훅도 safeHook으로 감싸지 않는다. 거부는 훅에서 던진 오류로만 할 수 있고, 상태를 읽지 못하면 호출이 실패한다.
  await ctx.tool.hook("execute.before", async (event) => {
    if (event.tool !== SUBAGENT_ACTION || !isRecord(event.input)) return
    const input = event.input
    const agent = typeof input.agent === "string" ? input.agent.trim() : undefined
    const sessionID = typeof input.sessionID === "string" && input.sessionID !== "" ? input.sessionID : undefined
    if (sessionID !== undefined) {
      // one-shot: 호출자의 plan-reviewer 자식에 다시 보내는 호출과 호출자의 다른 자식을 plan-reviewer로 바꾸는 호출을 거부한다.
      // omo `sendToTask`처럼 소유 확인 뒤에 본다. 그래서 다른 세션의 자식은 그대로 넘기고, opencode가 `is not a child`로 거부한다.
      // 없는 세션은 opencode가 `Subagent session not found`로 거부한다.
      const child = await ctx.session.get({ sessionID: sessionID as Parameters<Context["session"]["get"]>[0]["sessionID"] })
        .catch((error: unknown) => {
          if (error instanceof Error && "_tag" in error && error._tag === SESSION_NOT_FOUND) return undefined
          throw error
        })
      if (child?.parentID === event.sessionID && (child.agent === PLAN_REVIEWER || agent === PLAN_REVIEWER)) {
        throw new Error(PLAN_REVIEWER_SEND_DENIAL)
      }
      return
    }
    if (agent !== PLAN_REVIEWER) return
    const state = await tracker.stateFor(event.sessionID)
    const verdict = evaluateInvocationGuard(agent, state)
    if (verdict.kind === "deny") throw new Error(verdict.message)
    const contract = contractText(typeof input.prompt === "string" ? input.prompt : "", state, ctx.location.directory)
    if (contract.denied) throw new Error(contract.text)
    event.input = { ...input, prompt: contract.text }
  })
  // `subagent`로 만든 plan-reviewer 자식의 첫 프롬프트를 표준 문장 하나로 바꾼다. opencode가 붙인 첫 줄을 뺀다.
  // 이 훅은 safeHook으로 감싸지 않는다(fail-closed). `session.get`이 실패하면 어떤 자식인지 알 수 없어서, 첫 줄이 맞는 모든 자식의
  // 시작이 실패한다. plan-reviewer에 계약 없는 프롬프트가 가는 것보다 낫기 때문에 의도한 동작이다.
  // Code Mode frame 프롬프트는 바꾸지 않는다(opencode가 기록의 frame으로 시도를 센다). 대신 첫 frame에서 계약을 정하고 저장한다.
  await ctx.session.hook("prompt", async (event) => {
    const text = event.prompt.text
    const framed = splitFrame(text)
    if (framed === undefined && !text.startsWith(`${SPAWN_LINE}\n`)) return
    const session = await ctx.session.get({ sessionID: event.sessionID })
    if (session.agent !== PLAN_REVIEWER || session.parentID === undefined) return
    if (framed !== undefined) {
      await pinnedContract(event.sessionID, session.parentID, framed.task)
      return
    }
    const stored = await ctx.session.context({ sessionID: event.sessionID })
    if (stored.some((message) => message.type === "user")) return
    event.prompt.text = contractText(text, await tracker.stateFor(session.parentID), ctx.location.directory).text
  })
  // plan-reviewer 자식의 모델 요청에서 Code Mode frame 프롬프트의 `Task:` 뒤 본문을 고정한 계약으로 바꾼다. frame 줄(출력 도구 지시
  // 포함)은 둔다. 이 훅도 safeHook으로 감싸지 않는다. 상태를 읽지 못하면 plan-reviewer의 요청만 실패한다.
  const applyCodeModeContract = async (event: SessionContext) => {
    if (event.agent !== PLAN_REVIEWER) return
    const firstTask = event.messages.flatMap((message) => message.role !== "user" ? [] : message.content.flatMap((part) => {
      const framed = part.type === "text" ? splitFrame(part.text) : undefined
      return framed === undefined ? [] : [framed.task]
    }))[0]
    if (firstTask === undefined) return
    const session = await ctx.session.get({ sessionID: event.sessionID })
    if (session.parentID === undefined) return
    const contract = await pinnedContract(event.sessionID, session.parentID, firstTask)
    event.messages = event.messages.map((message) => message.role !== "user" ? message : {
      ...message,
      content: message.content.map((part) => {
        const framed = part.type === "text" ? splitFrame(part.text) : undefined
        return framed === undefined ? part : { ...part, text: framed.frame + contract }
      }),
    })
  }
  await ctx.session.hook("context", applyCodeModeContract)
  await ctx.session.hook("compaction", applyCodeModeContract)
  await ctx.session.hook("generate", applyCodeModeContract)
  const events = ctx.event.subscribe({ types: ["session.deleted"] })
  // 이벤트마다 오류를 따로 받는다. 그래서 키 하나를 지우지 못해도 다음 세션의 키는 지운다.
  const forget = safeHook(warn, async (sessionID: string) => {
    await tracker.forget(sessionID)
    await ctx.storage.remove(REVIEW_KEY_PREFIX + sessionID)
  })
  void safeHook(warn, async () => { for await (const event of events) await forget(event.data.sessionID) })()
  // 서버가 꺼져 있을 때 지운 세션의 키는 시작할 때 지운다. 플러그인 설정을 기다리게 하지 않는다.
  // `plan-review:` 키도 같은 판정으로 지운다. 그래서 삭제 이벤트에서 지우지 못한 키도 다음 시작에서 지운다.
  // 두 정리는 따로 오류를 받는다. 그래서 하나가 실패해도 다른 하나는 실행한다.
  const isGone = (sessionID: string) => isSessionGone(ctx.session, sessionID, warn)
  const sweepReviewKeys = async () => {
    for (let after: string | undefined;;) {
      const page = await ctx.storage.scan({ prefix: REVIEW_KEY_PREFIX, after })
      for (const entry of page.entries) {
        if (await isGone(entry.key.slice(REVIEW_KEY_PREFIX.length))) await ctx.storage.remove(entry.key)
      }
      if (page.next === undefined) break
      after = page.next
    }
  }
  const swept = (async () => {
    await safeHook(warn, () => tracker.sweep(isGone))()
    await safeHook(warn, sweepReviewKeys)()
  })()
  return { stateFor: tracker.stateFor, swept }
}
