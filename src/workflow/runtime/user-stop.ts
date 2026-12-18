// senpi의 사용자 Stop과 Resume(`AgentSession.stop`, `EngineTurnHold.releaseAll("input")`)과 omo의 연결(`event-bridge.ts`의
// `session_hold_changed`, `session_start`, `before_agent_start`)을 opencode 사건에 맞췄다.
// - Stop: 부모 세션의 `session.execution.interrupted`(reason `user`)이다. TUI Esc와 interrupt API가 이것을 만든다.
//   플러그인이 노드 세션에 보낸 interrupt도 같은 사건이므로 뺀다(`ownInterrupt`). 쉬고 있는 세션의 interrupt는 사건이 없다.
// - Resume: 그 세션에 사람이 보낸 프롬프트이다(`prompt` 훅). synthetic 메시지는 이 훅을 지나지 않는다(opencode core `session/prompt.ts`).
// - 프롬프트마다 놓친 Resume을 다시 확인한다(omo `before_agent_start`의 `releaseStale`).
// - 플러그인이 시작할 때 이전 프로세스의 Stop을 복원한다(omo `session_start`의 `restore`와 `reconciled`). 재시작 복구(`recover`)는 그 둘 사이에 한다.
// - opencode는 플러그인을 location마다 하나 만들고, 세션 사건은 모든 인스턴스에 온다. senpi의 hold 기록은 세션마다 하나이므로,
//   이 인스턴스는 자기 location의 세션만 다룬다(실측: 다른 location의 인스턴스가 같은 Stop을 두 번 처리했다).
import { existsSync } from "node:fs"
import { readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { safeHook, type Warn } from "../../hooks"
import { subscribeUntilStopped, WORKFLOW_PROMPT_METADATA } from "../adapter/opencode-sessions"
import type { WorkflowSessionPort } from "../adapter/types"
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
  /** 끊긴 노드와 저장된 run의 재시작 복구이다. 멈춤 기록을 복원한 뒤, 재조정하기 전에 부른다. */
  readonly recover: () => Promise<void>
  readonly warn: Warn
}): Promise<() => void> {
  const { holds, runPause, warn } = deps
  // 지운 세션에는 다룰 Stop이 없다. 그 밖의 오류는 부른 곳이 알린다.
  const locate = async (sessionID: string): Promise<"ours" | "other" | "missing"> => {
    try {
      return (await ctx.session.get({ sessionID })).location.directory === ctx.location.directory ? "ours" : "other"
    } catch (error) {
      if (error instanceof Error && "_tag" in error && error._tag === "Session.NotFoundError") return "missing"
      throw error
    }
  }
  const ours = async (sessionID: string) => await locate(sessionID) === "ours"
  // 오너 결정: 지운 세션은 Resume할 수 없으므로 hold 기록과 함께 그 세션의 멈춤 기록 파일도 지운다. omo는 멈춤 기록을
  // 지우지 않는다. 멈춤 기록 경로에 쓸 수 없는 id(`PauseRegistry`와 같은 규칙)는 파일을 건드리지 않는다.
  const forget = async (sessionID: string) => {
    holds.forget(sessionID)
    if (sessionID === "" || sessionID === "." || sessionID === ".." || /[\\/\0:]/.test(sessionID)) return
    await rm(pauseRecordPath(deps.stateDir, sessionID), { force: true })
  }
  // 스트림이 끝나거나 실패해도 Stop을 계속 받도록 노드 사건 구독과 같은 재구독 루프를 쓴다.
  const unsubscribe = subscribeUntilStopped(
    (signal) => ctx.event.subscribe({ signal, types: ["session.execution.interrupted", "session.deleted"] }),
    async (event) => {
      // 지운 세션의 기록은 쓸 곳이 없다. 노드 세션의 hold 기록은 어댑터도 지운다(`task-manager.ts`).
      if (event.type === "session.deleted") return forget(event.data.sessionID)
      const { data } = event
      if (data.reason !== "user" || deps.sessions.ownInterrupt(data.sessionID)) return
      if (await ours(data.sessionID)) holds.stamp(data.sessionID)
    },
    warn,
  )
  await ctx.session.hook("prompt", safeHook(warn, async ({ sessionID, metadata }) => {
    if (metadata?.[WORKFLOW_PROMPT_METADATA] === true || !await ours(sessionID)) return
    holds.releaseAll(sessionID)
    // 해제는 자식을 다시 시작하므로 자식의 재개 턴만큼 걸릴 수 있다. 그래서 프롬프트를 기다리게 하지 않는다.
    void runPause.bridgeFor(sessionID).releaseStale(sessionID).catch(warn)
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
