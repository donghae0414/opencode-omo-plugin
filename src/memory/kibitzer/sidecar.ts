// senpi omo-senpi components/memory/kibitzer/sidecar.ts(3be31222a0)를 이식했다.
// 바꾼 점: 자식은 opencode 내부 세션이다. 종료 요청은 대기 중인 슬롯을 먼저 취소한다.
import { createAdmission } from "./sidecar-admission"
import type {
  KibitzerOfferInput,
  KibitzerOfferResult,
  KibitzerSidecar,
  KibitzerSidecarOptions,
} from "./sidecar-contract"
import { createSidecarCore, isRecord } from "./sidecar-core"
import { createRecovery } from "./sidecar-recovery"
import { createTurnLifecycle } from "./sidecar-turn"
import { createWakeTransitions } from "./sidecar-wake"
import { decideWake } from "./wake-policy"

export {
  KIBITZER_REJECTED_AFTER_WAKES,
  KIBITZER_RESEED_FRACTION,
  KIBITZER_SIDECAR_MAX_TOKENS,
  KIBITZER_WAKE_DEADLINE_MS,
  KIBITZER_WAKE_TOOL_BUDGET,
} from "./sidecar-contract"
export type {
  KibitzerBufferedReason,
  KibitzerOfferInput,
  KibitzerOfferResult,
  KibitzerSidecar,
  KibitzerSidecarChildInput,
  KibitzerSidecarOptions,
  KibitzerSidecarState,
  KibitzerSidecarTimers,
  KibitzerSidecarToolBinding,
} from "./sidecar-contract"

const TASK_SUMMARY_HEAD_CHARS = 200

export function createKibitzerSidecar(options: KibitzerSidecarOptions): KibitzerSidecar {
  const core = createSidecarCore(options)
  const turns = createTurnLifecycle(core)
  const recovery = createRecovery(core)
  const admission = createAdmission(core, turns, recovery)
  const wake = createWakeTransitions(core, turns, admission, recovery)

  function offer(input: KibitzerOfferInput): Promise<KibitzerOfferResult> {
    return core.serialized(async () => {
      if (core.closing || core.state === "disposed") return { action: "buffered", reason: "disposed" }
      for (const path of input.surfaced) core.surfaced.add(path)
      if (core.state === "backoff") return { action: "buffered", reason: "backoff" }
      const decision = decideWake({
        candidates: input.candidates,
        offered: core.offered,
        surfaced: core.surfaced,
        maxItems: input.maxItems,
        cooldown: core.cooldown,
      })
      if (!decision.wake) return { action: "buffered", reason: decision.reason }
      if (input.taskSummary !== undefined) core.taskSummary = input.taskSummary
      const current = core.child
      switch (core.state) {
        case "turn_running": {
          const turn = core.activeTurn
          if (turn === undefined || current === undefined)
            throw new Error("kibitzer sidecar invariant broken: turn_running without a live turn")
          return wake.steer(current, turn, decision.candidates, input.maxItems)
        }
        case "idle":
          return current === undefined
            ? wake.seed(decision.candidates, input.maxItems)
            : wake.followUp(current, decision.candidates, input.maxItems)
        case "reseeding":
          return wake.seed(decision.candidates, input.maxItems)
        default:
          return core.state satisfies never
      }
    })
  }

  async function shutdown(): Promise<void> {

    core.closing = true
    core.admission?.abort()
    // 슬롯을 받고 자식을 만드는 중이면 그 생성은 직렬 큐를 잡고 있다. 슬롯을 지금 돌려주고 wake를 취소로 끝낸다.
    // 생성이 늦게 끝나면 seed가 그 자식을 프롬프트 없이 지운다.
    const starting = core.starting
    if (starting !== undefined && starting.abort === undefined) {
      starting.abort = "shutdown"
      turns.clearDeadline(starting)
      await admission.releaseLease(starting)
      turns.report(starting, { status: "cancelled", cause: "shutdown" }, [], undefined)
    }
    await core.serialized(async () => {
      if (core.state === "disposed") return
      recovery.clearBackoff()
      const turn = core.activeTurn
      const current = core.child
      if (turn !== undefined && current !== undefined) {
        turn.abort = "shutdown"
        turns.clearDeadline(turn)
        await turns.abortHandle(current.handle, "shutdown")

        await wake.settle(turn, { status: "cancelled" })
      }
      recovery.disposeChild()
      core.activeTurn = undefined
      core.pendingReseed = undefined
      core.carry = []
      core.state = "disposed"
    })
  }

  function rememberTask(payload: unknown): void {
    if (core.taskSummary !== undefined) return
    const text =
      typeof payload === "string"
        ? payload
        : isRecord(payload) && typeof payload.prompt === "string"
          ? payload.prompt
          : undefined
    const line = text?.replace(/\s+/g, " ").trim()
    if (line === undefined || line.length === 0) return
    core.taskSummary = line.length > TASK_SUMMARY_HEAD_CHARS ? line.slice(0, TASK_SUMMARY_HEAD_CHARS) : line
  }

  return {
    sessionId: core.sessionId,
    state: () => core.state,
    events: {
      onPrompt(payload, branch): boolean {
        if (core.state === "disposed") return false
        rememberTask(payload)
        return core.stream.onPrompt(payload, branch)
      },
      onToolCall: (payload, branch) => core.state !== "disposed" && core.stream.onToolCall(payload, branch),
      onToolResult: (payload, branch) => core.state !== "disposed" && core.stream.onToolResult(payload, branch),
      size: () => core.stream.size(),
      lastCursor: () => core.stream.lastCursor(),
    },
    offer,
    shutdown,
    whenIdle: core.whenIdle,
  }
}
