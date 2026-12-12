// senpi builtin/loop-guard/index.ts(fd94da8ccd)를 opencode 훅으로 옮겼다.
// 수정: senpi `tool_execution_start`와 `tool_call` 대신 opencode tool `execute.before` 훅 하나를 쓴다. 리마인더와 escalation
// 메시지는 steer synthetic 메시지이다. 차단은 훅에서 던진 오류이다(opencode는 그 호출만 실패시킨다). 턴 끊기는
// `session.interrupt`이고, senpi `agent_settled` 대신 `session.wait`가 끝난 뒤 회복 메시지로 새 턴을 시작한다.
// senpi의 wake source·continuation hold 이벤트와 UI 토스트는 opencode에 대응하는 곳이 없어서 뺐다.

import type { Plugin } from "@opencode/plugin"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import type { Warn } from "../hooks.ts"
import { NoticeGate, detectLoop } from "./detectors.ts"
import { IdenticalLoopEscalation } from "./escalation.ts"
import {
  LOOP_GUARD_ABORTED_CALL, buildLoopGuardBlockReason, buildLoopGuardHardStopSteer, buildLoopGuardHardStopWarning, buildLoopGuardReminder,
  escalationTitle, noticeTitle,
} from "./notice.ts"
import { ToolCallTracker } from "./tracker.ts"

type Context = Pick<Plugin.Context, "tool" | "event"> & {
  readonly session: Pick<Plugin.Context["session"], "hook" | "synthetic" | "interrupt" | "wait">
}
type BeforeExecute = ToolHooks["execute.before"]

export const LOOP_GUARD_SOURCE = "loop-guard"

class SessionGuard {
  readonly tracker = new ToolCallTracker()
  readonly gate = new NoticeGate()
  readonly escalation = new IdenticalLoopEscalation()
  /** 턴 끊기를 결정한 뒤 끊긴 턴이 끝날 때까지 true이다. senpi의 `ctx.abort("system")` 뒤 중단된 abort signal에 대응한다. */
  aborting = false
}

/**
 * 같은 도구 호출 반복을 감지한다. 같은 호출 3회, 거의 같은 호출 5회, 주기 2~6의 패턴 3회에서 리마인더를 보낸다.
 * identical 리마인더를 두 번 무시하면 같은 호출을 막고, 막힌 호출이 3개가 되면 턴을 끊고 회복 메시지로 새 턴을 시작한다.
 * 턴을 끊으면 끊긴 턴이 끝날 때까지 그 세션의 다른 호출(Code Mode 안의 호출도)은 실행하지 않는다.
 * Code Mode 안의 호출은 세지 않는다. senpi도 eval 안의 호출은 이 확장에 오지 않는다.
 * 상태는 omo처럼 메모리의 세션별 Map에 둔다. 사용자 프롬프트가 오거나 세션을 지우면 그 세션의 상태를 지운다.
 */
export async function registerLoopGuard(ctx: Context, warn: Warn) {
  const sessions = new Map<string, SessionGuard>()
  const guard = (sessionID: string) => {
    let state = sessions.get(sessionID)
    if (!state) {
      state = new SessionGuard()
      sessions.set(sessionID, state)
    }
    return state
  }

  // senpi처럼 escalation 메시지의 전송 결과와 상관없이 턴을 끊는다. 턴이 끝나기 전에 사용자 프롬프트가 세션 상태를 지웠으면
  // senpi가 사용자 입력에서 `pendingRecoveryToolName`을 지우는 것과 같이 회복 메시지를 보내지 않는다.
  const hardStop = async (
    sessionID: BeforeExecute["sessionID"], state: SessionGuard, toolName: string, blockedCallCount: number, announce: boolean,
  ) => {
    if (announce) {
      await Promise.resolve(ctx.session.synthetic({
        sessionID, text: buildLoopGuardHardStopWarning(toolName, blockedCallCount), description: escalationTitle(toolName),
        metadata: { source: LOOP_GUARD_SOURCE, kind: "escalation" }, resume: false,
      })).catch(warn)
    }
    // senpi의 abort signal은 끊긴 턴에만 있다. 그래서 끊긴 턴이 끝나면(회복 메시지가 새 턴을 시작하기 전에) 표시를 지운다.
    try {
      await ctx.session.interrupt({ sessionID })
      await ctx.session.wait({ sessionID })
    } finally {
      state.aborting = false
    }
    if (!announce || sessions.get(sessionID) !== state) return
    await ctx.session.synthetic({
      sessionID, text: buildLoopGuardHardStopSteer(toolName), metadata: { source: LOOP_GUARD_SOURCE, kind: "recovery" },
    })
  }

  // 이 훅은 safeHook으로 감싸지 않는다. 차단은 훅에서 던진 오류로만 할 수 있다.
  // opencode는 한 응답의 병렬 호출마다 이 훅을 동시에 실행한다. 그래서 기록, 감지, 결정을 첫 `await` 전에 한다.
  // 그러면 호출 순서대로 결정한다. senpi는 한 호출의 기록과 결정을 이어서 실행한다.
  // 턴 끊기를 결정한 뒤의 호출은 기록하지 않고 막는다. senpi는 abort 뒤 같은 응답의 남은 호출을 준비하지 않는다(`batch_abort`).
  // Code Mode 안의 호출도 막는다. senpi의 eval 셀은 끊긴 턴과 같은 abort signal을 쓴다.
  await ctx.tool.hook("execute.before", async (event) => {
    const state = guard(event.sessionID)
    if (state.aborting) throw new Error(LOOP_GUARD_ABORTED_CALL)
    if (event.codemode) return
    const record = state.tracker.record(event.tool, event.input)
    state.escalation.observeAttempt(record)
    const detection = detectLoop(state.tracker.records, state.gate)
    if (detection !== undefined) state.escalation.observeNotice(detection)
    const decision = state.escalation.consumeToolCall(record)
    if (decision.kind === "hardStop") state.aborting = true
    if (detection !== undefined) {
      await Promise.resolve(ctx.session.synthetic({
        sessionID: event.sessionID, text: buildLoopGuardReminder(detection), description: noticeTitle(detection),
        metadata: { source: LOOP_GUARD_SOURCE, kind: detection.kind }, resume: false,
      })).catch(warn)
    }
    if (decision.kind === "allow") return
    if (decision.kind === "hardStop") {
      void hardStop(event.sessionID, state, decision.toolName, decision.blockedCallCount, decision.announce).catch(warn)
      // senpi는 abort를 차단 결과보다 먼저 본다. 그래서 턴을 끊는 호출도 `Operation aborted`로 끝난다.
      throw new Error(LOOP_GUARD_ABORTED_CALL)
    }
    throw new Error(buildLoopGuardBlockReason(decision.toolName, decision.blockedCallCount))
  })
  await ctx.session.hook("prompt", (event) => void sessions.delete(event.sessionID))
  const events = ctx.event.subscribe({ types: ["session.deleted"] })
  void (async () => {
    for await (const event of events) sessions.delete(event.data.sessionID)
  })().catch(warn)
}
