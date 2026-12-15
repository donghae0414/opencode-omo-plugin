// senpi omo-senpi `components/memory/trigger-wiring.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: senpi 이벤트 등록(`register(pi)`) 대신 `register.ts`가 부르는 메서드를 돌려준다.
// - `agent_settled` → `settled(sessionId)`: opencode `experimental.idle`이다. 이 훅은 turn이 정상으로 끝날 때만 실행되므로(실측) omo가
//   `agent_end`에서 기록한 aborted·willRetry 결과는 없다. 그런 turn은 처음부터 여기에 오지 않는다.
// - `session_compact`(accepted) → `compacted(sessionId)`: opencode `compaction` 훅이다.
// - `/reflect`는 omo처럼 `reflectionSink`(`reflection-wiring.ts`의 `requestReflection`)로 예약한다. omo에서도 쓰지 않는
//   `requestManualReflection`과 그것만 쓰는 `whenIdle`은 옮기지 않았다.
// Reflection trigger wiring (plan todo 22): translates senpi run lifecycle events into reflection
// machine evaluations. Compaction is observed only - an accepted session_compact records a pending
// flag that is consumed at the NEXT successful settle, never launching from the compact event
// itself, because the compacted turn is usually retried right after. Launches are fire-and-forget
// through an injected callback (todo 23 plugs the worker in); this component never sends a visible
// message and never awaits the launch inside a host event handler.

import type { ReflectionEvent, ReflectionRequest, TriggerConfig } from "./core/reflection/machine"
import type { ReservationResult } from "./core/reflection/reservation"
import type { MemorySettings } from "../options.ts"

import type { ComponentLogger } from "./component-logger"
import type { MemoryPendingLedger } from "./context"
import { resolveAgentReflectionSettings } from "./reflection-settings"

/** Resolved trigger policy including the reflection feature switch. */
export type ResolvedTriggerConfig = TriggerConfig & { readonly enabled: boolean }

/** Narrow view of memory-core's ReflectionReservationStore used by the wiring. */
export interface ReflectionTriggerEngine {
  evaluate(conversationId: string, event: ReflectionEvent, signal?: AbortSignal): Promise<ReservationResult | null>
}

/** Per-session memory state the wiring evaluates against. */
export interface ReflectionTriggerSession {
  readonly conversationId: string
  readonly ledger: MemoryPendingLedger
  readonly engine: ReflectionTriggerEngine
  /** When false, the wiring short-circuits before reserving. Defaults to true when absent. */
  readonly enabled?: boolean
}


export interface ReflectionTriggerWiringOptions {
  /** Resolves the bound memory session; undefined means memory is not active for this event. */
  readonly resolveSession: (sessionId: string) => ReflectionTriggerSession | undefined
  /** Launch action. Todo 23's detached worker plugs in here; the default is a no-op. */
  readonly onLaunch?: (request: ReflectionRequest) => void
  /**
   * Accepted-compaction observer. Kibitzer delivery drops that session's held nudges here: they
   * judged a transcript the compaction has just replaced. Kept on THIS seam rather than a second
   * session_compact handler so both consumers see exactly the same accepted events.
   */
  readonly onCompactionAccepted?: (conversationId: string) => void
  readonly logger?: ComponentLogger
}

export interface ReflectionTriggerWiring {
  /** opencode `experimental.idle`(senpi `agent_settled`)이다. */
  settled(sessionId: string, signal?: AbortSignal): Promise<void>
  /** opencode `compaction`(senpi 받아들인 `session_compact`)이다. */
  compacted(sessionId: string): void
}

export function createReflectionTriggerWiring(options: ReflectionTriggerWiringOptions): ReflectionTriggerWiring {
  const onLaunch = options.onLaunch ?? (() => {})
  async function evaluateAndLaunch(
    session: ReflectionTriggerSession,
    event: ReflectionEvent,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted()
    const result = await session.engine.evaluate(session.conversationId, event, signal)
    signal?.throwIfAborted()
    // Only the run that won the active slot launches now; a pending reservation launches when the
    // active run completes (todo 23), which is what keeps repeated settles down to a single run.
    if (result?.status !== "active") return
    launch(result.run.request)
  }

  function launch(request: ReflectionRequest): void {
    try {
      onLaunch(request)
    } catch (error: unknown) {
      options.logger?.warn("omo-senpi memory reflection launch failed", { error: describe(error) })
    }
  }

  return {
    async settled(sessionId: string, signal?: AbortSignal): Promise<void> {
      const session = options.resolveSession(sessionId)
      if (!session) return
      if (session.enabled === false) {
        session.ledger.pendingCompaction = false
        return
      }

      // Not tracked through whenIdle: the host already awaits this handler.
      try {
        if (session.ledger.pendingCompaction) {
          await session.engine.evaluate(session.conversationId, { kind: "compaction_accepted" }, signal)
          signal?.throwIfAborted()
          session.ledger.pendingCompaction = false
        }
        await evaluateAndLaunch(session, { kind: "settled", success: true }, signal)
      } catch (error: unknown) {
        if (signal?.aborted) return
        options.logger?.warn("omo-senpi memory reflection trigger failed", { error: describe(error) })
      }
    },

    compacted(sessionId: string): void {
      const session = options.resolveSession(sessionId)
      if (!session) return
      session.ledger.pendingCompaction = true
      try {
        options.onCompactionAccepted?.(session.conversationId)
      } catch (error: unknown) {
        // An observer must never cost the reflection flag this handler exists to record.
        options.logger?.warn("omo-senpi memory compaction observer failed", { error: describe(error) })
      }
    },

  }
}

/**
 * Resolved reflection trigger policy for the bound agent: per-agent overrides win field by field
 * over the base settings. A step_count of 0 (the default) disables threshold launches entirely.
 * `enabled` false short-circuits trigger evaluation before any reservation is made.
 */
export function resolveReflectionTriggerConfig(settings: Pick<MemorySettings, "reflection" | "agents">, agentName?: string): ResolvedTriggerConfig {
  const reflection = agentName === undefined ? settings.reflection : resolveAgentReflectionSettings(settings, agentName)
  return {
    enabled: reflection.enabled,
    stepCount: reflection.trigger.step_count,
    onCompaction: reflection.trigger.on_compaction,
  }
}


function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
