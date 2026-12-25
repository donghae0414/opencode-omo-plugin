// senpi의 사용자 Stop과 Resume(`AgentSession.stop`, `EngineTurnHold.releaseAll("input")`)과 omo의 연결(`event-bridge.ts`의
// `session_hold_changed`, `session_start`, `before_agent_start`)을 opencode 사건에 맞췄다.
// - Stop: 부모 세션의 `session.execution.interrupted`(reason `user`)이다. TUI Esc와 interrupt API가 이것을 만든다.
//   플러그인이 노드 세션에 보낸 interrupt도 같은 사건이므로 뺀다(`ownInterrupt`). 쉬고 있는 세션의 interrupt는 사건이 없다.
//   플러그인 내부 세션 전부(`isInternalSession`: workflow 노드, facts 추출, `/people --ask`, kibitzer)의 Stop은 다루지 않는다.
//   이 세션들에는 사람이 입력할 곳이 없다. 노드 밖의 내부 세션은 자기 도구 외의 모든 도구를 거부하므로 workflow를 띄울 수 없다.
//   opencode는 노드 도구의 권한 요청을 거절하거나 question을 취소하면 그 세션을 스스로 `stop(user)`로 멈춘다(core
//   `session/runner/step.ts`). omo는 Stop 호출 안에서만 hold를 찍는다(senpi `AgentSession.stop`).
// - Resume: 그 세션에 사람이 보낸 프롬프트이다(`prompt` 훅). synthetic 메시지는 이 훅을 지나지 않는다(opencode core `session/prompt.ts`).
//   hold는 그 프롬프트가 실행에 전달될 때(`session.inbox.delivered`) 푼다. opencode interrupt API는 중단을 받아들이면 바로 답하고,
//   그 실행의 `interrupted` 사건은 실행 정리가 끝난 뒤에 온다. 그 사이에 온 사람 프롬프트의 `prompt` 훅은 Stop 사건보다 먼저 불린다(#40,
//   실측 E211: 사람 메시지 enqueued → `interrupted` → 새 실행 `started` → 사람 메시지 `inbox.delivered`). 전달은 항상 Stop 사건 뒤이다.
//   senpi는 Stop 호출 안에서 hold를 찍으므로 이 틈이 없다. 실행 중인 턴이 이미 받은 프롬프트는 그 뒤의 Stop을 풀지 않는다.
// - 전달된 사람 프롬프트마다 놓친 Resume을 다시 확인한다(omo `before_agent_start`의 `releaseStale`).
// - 플러그인이 시작할 때 이전 프로세스의 Stop을 복원한다(omo `session_start`의 `restore`와 `reconciled`). 재시작 복구(`recover`)는 그 둘 사이에 한다.
// - opencode는 플러그인을 location마다 하나 만들고, 세션 사건은 모든 인스턴스에 온다. senpi의 hold 기록은 세션마다 하나이므로,
//   이 인스턴스는 자기 location의 세션만 다룬다(실측: 다른 location의 인스턴스가 같은 Stop을 두 번 처리했다).
import { existsSync } from "node:fs"
import { readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { safeHook, type Warn } from "../../hooks"
import { isInternalSession } from "../../internal-session"
import { subscribeUntilStopped, WORKFLOW_PROMPT_METADATA } from "../adapter/opencode-sessions"
import type { WorkflowSessionPort } from "../adapter/types"
import { TERMINAL_DAG_RUN_STATUSES } from "../engine/dag/types"
import type { DagRuntime } from "./dag-runtime"
import type { EngineRunPause } from "./engine-run-pause"
import type { SessionHolds } from "./session-holds"

/** 부모 세션의 멈춤 기록(`PauseRegistry`, `pause/<sessionID>.json`)이 있는지 본다. hold 기록을 남길지 정한다(`SessionHolds`). */
export const pauseRecorded = (stateDir: string) => (sessionID: string): boolean =>
  existsSync(pauseRecordPath(stateDir, sessionID))

const pauseRecordPath = (stateDir: string, sessionID: string) => join(stateDir, "pause", `${sessionID}.json`)

export async function wireUserStop(ctx: Pick<Plugin.Context, "event"> & {
  readonly location: { readonly directory: string }
  readonly session: Pick<Plugin.Context["session"], "hook" | "get">
}, deps: {
  readonly stateDir: string
  readonly holds: SessionHolds
  readonly runPause: EngineRunPause
  readonly sessions: Pick<WorkflowSessionPort, "ownInterrupt">
  /** 지운 부모 세션의 run을 찾고 취소한다. */
  readonly runtime: Pick<DagRuntime, "manager" | "cancel">
  /** 끊긴 노드와 저장된 run의 재시작 복구이다. 멈춤 기록을 복원한 뒤, 재조정하기 전에 부른다. */
  readonly recover: () => Promise<void>
  readonly warn: Warn
}): Promise<() => void> {
  const { holds, runPause, warn } = deps
  // 지운 세션에는 다룰 Stop이 없다. 그 밖의 오류는 부른 곳이 알린다.
  const lookup = async (sessionID: string) => {
    try {
      return await ctx.session.get({ sessionID })
    } catch (error) {
      if (error instanceof Error && "_tag" in error && error._tag === "Session.NotFoundError") return undefined
      throw error
    }
  }
  const locate = async (sessionID: string): Promise<"ours" | "other" | "missing"> => {
    const session = await lookup(sessionID)
    if (session === undefined) return "missing"
    return session.location.directory === ctx.location.directory ? "ours" : "other"
  }
  const ours = async (sessionID: string) => await locate(sessionID) === "ours"
  // 사람이 보낸 프롬프트 중 아직 실행에 전달되지 않은 것이다(세션마다 messageID). inbox id는 `prompt` 훅의 messageID이다
  // (core `session.ts`의 `prompt`). 이 기록은 플러그인 메모리에만 있다. opencode inbox는 DB 테이블이므로(core `session/inbox.ts`)
  // 재시작 뒤에도 남는다. 알려진 제한: 사람 메시지가 inbox에 들어간 뒤 전달되기 전에 서버가 다시 시작하면, 그 메시지는 Resume이 되지
  // 않는다. 실행 claim이 남은 경우에는 opencode가 재시작 때 그 턴을 다시 잇고(core `session/execution/restart.ts`의
  // `resumeSuspendedSessions`), 그 턴이 메시지를 전달한다. claim을 쓰기 전에 서버가 멈춘 경우에는 재시작이 세션을 깨우지 않는다
  // (`wake_on_restart`는 job 알림에만 참이다, core `job.ts`). 그 메시지는 다음 실행과 같이 전달된다. 두 경우 모두 run은 다음
  // 사람 메시지까지 멈춘 채로 남는다(docs/senpi-parity.md).
  // `prompt` 훅 뒤에 inbox에 들어가지 못한 메시지(예: `prepare` 실패)의 id는 지우지 않는다. 동작에는 영향이 없다.
  const pending = new Map<string, Set<string>>()
  const settle = (sessionID: string, messageID: string) => {
    const messages = pending.get(sessionID)
    if (!messages?.delete(messageID)) return false
    if (messages.size === 0) pending.delete(sessionID)
    return true
  }
  // 오너 결정: 지운 세션은 Resume할 수 없고 run 결과를 받을 곳도 없다. 그래서 그 세션이 부모인 끝나지 않은 run(멈춘 run 포함)을
  // 취소하고, hold 기록과 그 세션의 멈춤 기록 파일도 지운다. omo는 부모 세션 삭제를 받지 않으므로 run을 취소하지 않고 멈춤 기록도
  // 지우지 않는다. 취소는 `dag-runtime.ts`의 `cancel`을 쓴다. 그 취소가 노드를 멈추고, 멈춤 기록에서 run을 빼고, 노드의 hold와
  // 부모의 울타리를 푼다. 그래서 hold 기록을 지우기 전에 취소한다.
  // 멈춤 기록 경로에 쓸 수 없는 id(`PauseRegistry`와 같은 규칙)는 파일을 건드리지 않는다.
  const forget = async (sessionID: string) => {
    for (const run of deps.runtime.manager.list(sessionID)) {
      if (TERMINAL_DAG_RUN_STATUSES.has(run.status)) continue
      try {
        await deps.runtime.cancel(sessionID, run.runId, "parent_session_deleted")
      } catch (error) {
        await warn(error)
      }
    }
    holds.forget(sessionID)
    if (sessionID === "" || sessionID === "." || sessionID === ".." || /[\\/\0:]/.test(sessionID)) return
    await rm(pauseRecordPath(deps.stateDir, sessionID), { force: true })
  }
  // 스트림이 끝나거나 실패해도 Stop을 계속 받도록 노드 사건 구독과 같은 재구독 루프를 쓴다.
  const unsubscribe = subscribeUntilStopped(
    (signal) => ctx.event.subscribe({ signal, types: [
      "session.execution.interrupted", "session.deleted", "session.inbox.delivered", "session.inbox.cancelled",
    ] }),
    // 사건은 하나씩 차례로 다룬다(`subscribeUntilStopped`). 그래서 Stop의 hold는 그 뒤에 온 전달보다 먼저 찍힌다.
    async (event) => {
      switch (event.type) {
        // 지운 세션의 기록은 쓸 곳이 없다. 노드 세션의 hold 기록은 어댑터도 지운다(`task-manager.ts`).
        case "session.deleted":
          pending.delete(event.data.sessionID)
          return forget(event.data.sessionID)
        case "session.inbox.cancelled":
          settle(event.data.sessionID, event.data.inboxID)
          return
        case "session.inbox.delivered": {
          const { sessionID } = event.data
          if (!settle(sessionID, event.data.inboxID)) return
          holds.releaseAll(sessionID)
          // 해제는 자식을 다시 시작하므로 자식의 재개 턴만큼 걸릴 수 있다. 그래서 다음 사건을 기다리게 하지 않는다.
          void runPause.bridgeFor(sessionID).releaseStale(sessionID).catch(warn)
          return
        }
        case "session.execution.interrupted": {
          const { data } = event
          if (data.reason !== "user" || deps.sessions.ownInterrupt(data.sessionID)) return
          const session = await lookup(data.sessionID)
          if (session?.location.directory === ctx.location.directory && !isInternalSession(session)) holds.stamp(data.sessionID)
          return
        }
      }
    },
    warn,
  )
  await ctx.session.hook("prompt", safeHook(warn, async ({ sessionID, messageID, metadata }) => {
    if (metadata?.[WORKFLOW_PROMPT_METADATA] === true || !await ours(sessionID)) return
    pending.set(sessionID, (pending.get(sessionID) ?? new Set()).add(messageID))
  }))
  const registered = (await readdir(join(deps.stateDir, "pause")).catch(() => [] as string[]))
    .filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length))
  const restored: string[] = []
  for (const sessionID of new Set([...holds.sessions(), ...registered])) {
    try {
      const where = await locate(sessionID)
      if (where === "missing") await forget(sessionID)
      if (where !== "ours") continue
      await runPause.bridgeFor(sessionID).restore(sessionID)
      restored.push(sessionID)
    } catch (error) {
      await warn(error)
    }
  }
  // 복원이 멈춘 run의 admission barrier를 닫은 뒤에 복구한다. 먼저 복구하면 Stop 동안 대기열에 있던 노드가
  // 열린 barrier를 보고 첫 프롬프트를 받는다. 재조정은 복구한 run과 노드를 보므로 복구 뒤에 한다.
  await deps.recover()
  for (const sessionID of restored) {
    try {
      await runPause.bridgeFor(sessionID).reconciled(sessionID)
    } catch (error) {
      await warn(error)
    }
  }
  return unsubscribe
}
