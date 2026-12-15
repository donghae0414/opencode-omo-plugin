// senpi omo-senpi components/memory/kibitzer/sidecar-admission.ts(3be31222a0)를 이식했다.
// 바꾼 점: 세션 실행기와 무관하게 원본 슬롯 획득과 반환 순서를 유지한다.
import type { KibitzerOfferResult } from "./sidecar-contract"
import { describe, type SidecarCore, type Turn } from "./sidecar-core"
import { startFailureEnd } from "./sidecar-outcome"
import type { SidecarRecovery } from "./sidecar-recovery"
import type { TurnLifecycle } from "./sidecar-turn"
import type { KibitzerWakeAdmission } from "./wake-slot"

export type Admission = KibitzerWakeAdmission | { readonly status: "error"; readonly error: unknown }

export interface SidecarAdmission {

  admit(): Promise<Admission>

  releaseLease(turn: Turn): Promise<void>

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
