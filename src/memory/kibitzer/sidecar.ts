// omo 원본 omo-senpi `components/memory/kibitzer/sidecar.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점: 종료할 때 슬롯을 받고 자식을 만드는 중인 wake가 있으면, 그 슬롯을 바로 돌려주고 wake를 취소로 기록한다.
//
// 상주 Kibitzer이다. 바인딩된 메인 세션 하나에 프로세스 내부 자식이 하나 있다. 자식은 wake 조건을 채우는
// 첫 묶음에서 늦게 만들어진다. 세션이 종료되면 자식을 지우고, 그 뒤에는 다시 만들지 않는다.
//
// 전체 수명 주기는 세션별 뮤텍스 뒤의 작은 상태 기계이다:
//
//   idle ──wake──▶ turn_running ──settle──▶ idle
//                       │   ▲                  │  컨텍스트 예산에 도달
//                       │   └─ 늦은 steer는 followUp 하나로 다시 보낸다
//                       │                      ▼
//              자식 실패 / 자식 없음      reseeding ──wake──▶ turn_running (대체 자식)
//                       ▼
//                    backoff ──timer──▶ idle (다음 wake가 늦게 다시 만든다)
//   any ──shutdown──▶ disposed
//
// 훅 이벤트는 동기로 제한된 이벤트 스트림에 들어가고, 버퍼에만 쌓인다. 프로바이더 턴은 `offer`가
// 자식이 보지 않았고 세션이 드러내지 않은 후보 경로를 가져올 때 일어난다. 그 턴이 시작되기 전에
// sidecar는 머신 전체의 wake lease 하나를 받는다(memory-core `recall-wake` 도메인: FIFO,
// `max_concurrent_wakes` 슬롯, 제한된 대기). 턴이 끝날 때까지 lease를 잡는다. 모든 슬롯이 사용
// 중이면 wake는 `slot_busy`로 버퍼에 쌓이고, 다음 훅이 다시 시도한다. 그 사이에 폴링은 없다.
// idle 자식은 `followUp`(새 추적 턴)으로 깨운다. 실행 중인 턴에는 `steer`를 보낸다(senpi의 기본
// steering 모드는 다음 경계에서 대기 중인 모든 steer를 비운다). steer에는 두 번째 lease가 필요 없다.
// 자식 자신의 이벤트 스트림이 sidecar의 계측 도구이다. 이 스트림으로 wake별 예산을 위해 도구 호출을
// 세고, 어떤 steer가 대화 기록에 닿았는지 확인하고, 컨텍스트 추정을 위해 프로바이더 사용량을 읽는다.
// 예산, 마감 시간, 종료 때문에 중단하는 것은 실패가 아니다. 실패한 자식은 지수 backoff에 들어가고,
// 버퍼의 모든 이벤트를 다음 자식을 위해 남긴다. 이 모든 종료 경로에서 lease를 돌려준다.
//
// 이 모듈은 공개 표면이고 조립 지점이다. 기계 장치는 책임별로 나뉜다: `sidecar-contract`(기본값과
// 타입), `sidecar-core`(공유 상태와 뮤텍스), `sidecar-envelope`(페이로드를 envelope 입력으로),
// `sidecar-turn`(추적 턴 하나: 예산, 소비, 사용량, 마감 시간, 중단, 보고), `sidecar-admission`(머신
// 전체 lease), `sidecar-recovery`(reseed 상태, backoff, 폐기), `sidecar-wake`(seed / followUp /
// steer / settle).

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
    // 뮤텍스보다 먼저 한다. wake lease를 기다리는 offer는 제한된 대기가 끝난 뒤가 아니라 지금 놓아야 한다.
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
        // 여기서 바로 정리한다. 종료는 중단된 턴이 결과를 보고하는 것에 의존하면 안 된다.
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
