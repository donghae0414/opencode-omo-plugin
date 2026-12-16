// omo 원본 omo-senpi `components/memory/kibitzer/sidecar-admission.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점: import 경로만 다르다.
//
// 프로바이더 턴 하나를 감싸는 머신 전체 wake lease이다. seed나 followUp은 시작 전에 lease 하나를 받고,
// 턴이 끝날 때까지 잡는다. steer는 같은 lease 아래에서 실행 중인 턴에 합류한다. 대기는 제한되고 중단할
// 수 있다(종료가 대기를 끊는다). lease는 먼저 오는 종료 경로에서 정확히 한 번 돌려준다. lease를 받지
// 못한 대기는 offer 결과로 바뀐다.

import type { KibitzerOfferResult } from "./sidecar-contract"
import { describe, type SidecarCore, type Turn } from "./sidecar-core"
import { startFailureEnd } from "./sidecar-outcome"
import type { SidecarRecovery } from "./sidecar-recovery"
import type { TurnLifecycle } from "./sidecar-turn"
import type { KibitzerWakeAdmission } from "./wake-slot"

export type Admission = KibitzerWakeAdmission | { readonly status: "error"; readonly error: unknown }

export interface SidecarAdmission {
  /** 머신 슬롯을 제한된 시간 동안 기다린다. 종료는 `core.admission`을 통해 대기를 중단한다. */
  admit(): Promise<Admission>
  /** 멱등이다. 어느 종료 경로든 첫 호출자가 슬롯을 돌려준다. 그 뒤의 호출자는 할 일이 없다. */
  releaseLease(turn: Turn): Promise<void>
  /** lease를 받지 못한 admission을 offer 결과로 바꾼다. 오류는 시작 실패이다. */
  refused(
    admission: Exclude<Admission, { status: "acquired" }>,
    generation: number,
    maxItems: number,
    candidateCount: number,
  ): KibitzerOfferResult
}

export function createAdmission(core: SidecarCore, turns: TurnLifecycle, recovery: SidecarRecovery): SidecarAdmission {
  async function admit(): Promise<Admission> {
    if (core.closing) return { status: "aborted" }
    const controller = new AbortController()
    core.admission = controller
    try {
      return await core.options.wakeSlot.acquire(controller.signal)
    } catch (error) {
      return { status: "error", error }
    } finally {
      core.admission = undefined
    }
  }

  async function releaseLease(turn: Turn): Promise<void> {
    const lease = turn.lease
    if (lease === undefined) return
    turn.lease = undefined
    try {
      if (!(await lease.release()))
        core.warn("omo-senpi kibitzer sidecar wake lease was already gone", { wake: turn.wake, slot: lease.slot })
    } catch (error) {
      core.warn("omo-senpi kibitzer sidecar wake lease release failed", {
        wake: turn.wake,
        slot: lease.slot,
        error: describe(error),
      })
    }
  }

  function refused(
    admission: Exclude<Admission, { status: "acquired" }>,
    generation: number,
    maxItems: number,
    candidateCount: number,
  ): KibitzerOfferResult {
    switch (admission.status) {
      case "busy":
        return { action: "buffered", reason: "slot_busy" }
      case "aborted":
        return { action: "buffered", reason: "disposed" }
      case "error": {
        const turn = turns.newTurn(generation, maxItems, candidateCount)
        turns.report(
          turn,
          startFailureEnd(new Error(`wake admission failed: ${describe(admission.error)}`)),
          [],
          undefined,
        )
        recovery.enterBackoff()
        return { action: "buffered", reason: "backoff" }
      }
      default:
        return admission satisfies never
    }
  }

  return { admit, releaseLease, refused }
}
