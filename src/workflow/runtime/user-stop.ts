// senpi의 사용자 Stop과 Resume(`AgentSession.stop`, `RunHolds.releaseDirectStops`)과 omo의 연결(`event-bridge.ts`의
// `session_hold_changed`, `session_start`, `before_agent_start`)을 opencode 사건에 맞췄다.
// - Stop: 부모 세션의 `session.execution.interrupted`(reason `user`)이다. TUI Esc와 interrupt API가 이것을 만든다.
//   플러그인이 노드 세션에 보낸 interrupt도 같은 사건이므로 뺀다(`ownInterrupt`). 쉬고 있는 세션의 interrupt는 사건이 없다.
// - Resume: 그 세션에 사람이 보낸 프롬프트이다(`prompt` 훅). synthetic 메시지는 이 훅을 지나지 않는다(opencode core `session/prompt.ts`).
// - 프롬프트마다 놓친 Resume을 다시 확인한다(omo `before_agent_start`의 `releaseStale`).
// - 플러그인이 시작할 때 이전 프로세스의 Stop을 복원한다(omo `session_start`의 `restore`와 `reconciled`).
// - opencode는 플러그인을 location마다 하나 만들고, 세션 사건은 모든 인스턴스에 온다. senpi의 hold 기록은 세션마다 하나이므로,
//   이 인스턴스는 자기 location의 세션만 다룬다(실측: 다른 location의 인스턴스가 같은 Stop을 두 번 처리했다).
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import { safeHook, type Warn } from "../../hooks"
import { WORKFLOW_PROMPT_METADATA } from "../adapter/opencode-sessions"
import type { WorkflowSessionPort } from "../adapter/types"
import type { EngineRunPause } from "./engine-run-pause"
import type { SessionHolds } from "./session-holds"

export async function wireUserStop(ctx: Pick<Plugin.Context, "event"> & {
  readonly location: { readonly directory: string }
  readonly session: Pick<Plugin.Context["session"], "hook" | "get">
}, deps: {
  readonly stateDir: string
  readonly holds: SessionHolds
  readonly runPause: EngineRunPause
  readonly sessions: Pick<WorkflowSessionPort, "ownInterrupt">
  readonly warn: Warn
}): Promise<() => void> {
  const { holds, runPause, warn } = deps
  // 지운 세션에는 다룰 Stop이 없다. 그 밖의 오류는 부른 곳이 알린다.
  const ours = async (sessionID: string) => {
    try {
      return (await ctx.session.get({ sessionID })).location.directory === ctx.location.directory
    } catch (error) {
      if (error instanceof Error && "_tag" in error && error._tag === "Session.NotFoundError") return false
      throw error
    }
  }
  const controller = new AbortController()
  void (async () => {
    for await (const event of ctx.event.subscribe({ signal: controller.signal, types: ["session.execution.interrupted"] })) {
      if (event.data.reason !== "user" || deps.sessions.ownInterrupt(event.data.sessionID)) continue
      if (await ours(event.data.sessionID).catch(async (error: unknown) => { await warn(error); return false }))
        holds.stamp(event.data.sessionID)
    }
  })().catch(warn)
  await ctx.session.hook("prompt", safeHook(warn, async ({ sessionID, metadata }) => {
    if (metadata?.[WORKFLOW_PROMPT_METADATA] === true || !await ours(sessionID)) return
    holds.releaseDirectStops(sessionID)
    // The release resumes children, which can take as long as their resume turns, so it never holds the prompt.
    void runPause.bridgeFor(sessionID).releaseStale(sessionID).catch(warn)
  }))
  const registered = (await readdir(join(deps.stateDir, "pause")).catch(() => [] as string[]))
    .filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length))
  for (const sessionID of new Set([...holds.sessions(), ...registered])) {
    try {
      if (!await ours(sessionID)) continue
      const bridge = runPause.bridgeFor(sessionID)
      await bridge.restore(sessionID)
      await bridge.reconciled(sessionID)
    } catch (error) {
      await warn(error)
    }
  }
  return () => controller.abort()
}
