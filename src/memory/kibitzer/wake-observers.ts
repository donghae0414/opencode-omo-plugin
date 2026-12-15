// omo 원본 omo-senpi `components/memory/kibitzer/wake-observers.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점(오너 결정 Q9, telemetry 내보내기 없음): omo는 `globalThis`의 공유 기록(`KIBITZER_TELEMETRY_OBSERVERS_KEY`,
// `sharedKibitzerTelemetryObservers`)으로 다른 패키지의 telemetry가 구독하게 한다. 이 플러그인에는 telemetry가 없다. 그래서 공유 기록을
// 두지 않고, 플러그인 인스턴스가 `createKibitzerTelemetryObservers`로 만드는 지역 관찰자만 둔다. 신호는 omo처럼 개수만 담는다.
import type { KibitzerBufferedReason, KibitzerOfferResult } from "./sidecar-contract"
import type { KibitzerWakeOutcome, KibitzerWakeStatus } from "./sidecar-outcome"

/**
 * Counts only, by construction: the nudge PATHS and HINTS a wake produced stay inside the memory
 * component, so an observer cannot export a user's private memory corpus even by mistake.
 */
export type KibitzerTelemetrySignal =
  | {
      readonly kind: "wake"
      readonly sessionId: string
      readonly wake: number
      readonly generation: number
      readonly status: KibitzerWakeStatus
      readonly nudges: number
      readonly candidateCount: number
      readonly toolCalls: number
      readonly durationMs: number
      readonly slotWaitMs: number
      readonly model?: string
      readonly usage?: {
        readonly input: number
        readonly output: number
        readonly cacheRead: number
        readonly cacheWrite: number
      }
    }
  | {
      readonly kind: "offer"
      readonly sessionId: string
      readonly action: KibitzerOfferResult["action"]
      readonly reason?: KibitzerBufferedReason
    }

export type KibitzerTelemetryObserver = (signal: KibitzerTelemetrySignal) => void

export interface KibitzerTelemetryObservers {
  readonly subscribe: (observer: KibitzerTelemetryObserver) => () => void
  readonly notify: (signal: KibitzerTelemetrySignal) => void
}

export function createKibitzerTelemetryObservers(
  onObserverError?: (error: unknown) => void,
): KibitzerTelemetryObservers {
  const observers = new Set<KibitzerTelemetryObserver>()
  return {
    subscribe: (observer) => {
      observers.add(observer)
      return () => {
        observers.delete(observer)
      }
    },
    notify: (signal) => {
      for (const observer of observers) {
        try {
          observer(signal)
        } catch (error) {
          // A wake must settle even when a telemetry observer throws.
          onObserverError?.(error)
        }
      }
    },
  }
}

export function kibitzerOfferSignal(sessionId: string, result: KibitzerOfferResult): KibitzerTelemetrySignal {
  return {
    kind: "offer",
    sessionId,
    action: result.action,
    ...(result.action === "buffered" ? { reason: result.reason } : {}),
  }
}

export function kibitzerWakeSignal(outcome: KibitzerWakeOutcome): KibitzerTelemetrySignal {
  return {
    kind: "wake",
    sessionId: outcome.sessionId,
    wake: outcome.wake,
    generation: outcome.generation,
    status: outcome.status,
    nudges: outcome.nudges.length,
    candidateCount: outcome.candidateCount,
    toolCalls: outcome.toolCalls,
    durationMs: outcome.durationMs,
    slotWaitMs: outcome.slotWaitMs,
    ...(outcome.model === undefined ? {} : { model: outcome.model }),
    ...(outcome.usage === undefined ? {} : { usage: { ...outcome.usage } }),
  }
}
