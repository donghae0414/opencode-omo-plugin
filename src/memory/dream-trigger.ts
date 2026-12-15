// omo 원본 omo-senpi `components/memory/dream-trigger.ts`(oh-my-openagent 4cda6c98f2)를 opencode 훅에 맞춰 이식했다.
// 바꾼 점(오너 결정 B3b-Q2):
// - senpi `pi.on` 등록 대신 `register.ts`가 opencode 훅에서 부르는 메서드이다. 무장은 turn이 정상으로 끝날 때
//   (`experimental.idle`, senpi `agent_settled`)이다. 초기화는 새 입력(`prompt` 훅, senpi `input`·`agent_start`), 압축
//   (`compaction` 훅, senpi `session_compact`), 세션 끝(`session.deleted` 이벤트와 플러그인 정지, senpi
//   `session_shutdown`·`session_abort`)이다. opencode는 중단된 turn에서 idle 훅을 부르지 않는다
//   (opencode `packages/plugin/src/promise/session.ts:192-203`).
// - senpi event ctx의 동기 probe(`isIdle`, `hasPendingMessages`) 대신 세션 id를 받는 비동기 probe(`isIdle`)이다. opencode
//   플러그인 API에는 이 probe가 없다. `register.ts`가 `session.get`의 `time.busy`·`time.idle`로 만든다. 읽지 못하면
//   idle이 아닌 것으로 본다(omo와 같이 fail closed).
// - probe가 비동기이므로 probe 동안 새 입력이 오면 그 fire를 버린다(세션별 epoch). omo의 동기 probe와 같은 결과이다.
// - senpi의 교체된 event ctx(stale ctx) 처리는 opencode에 없으므로 뺐다.
import type { InFlightReads } from "./core/compile/in-flight-reads"
import type { MemoryIdentityPaths } from "./core/identity/layout"
import type { TranscriptJournal } from "./core/journal/store"
import type { ReservedRun } from "./core/reflection/machine"
import type { ReflectionReservationStore } from "./core/reflection/reservation"

import type { ComponentLogger } from "./component-logger"
import { fireDream } from "./dream-trigger-fire"
import type { DreamGateRejection, DreamTriggerSettings } from "./dream-trigger-gates"
import type { ShutdownEvaluator } from "./shutdown-drain"
import { isReflectionHostStopping } from "./worker/launcher-identity"

export * from "./dream-trigger-gates"

/** Per-session dream state the wiring evaluates against. */
export interface DreamTriggerSession {
  readonly conversationId: string
  readonly identity: string
  readonly identityPaths: MemoryIdentityPaths
  readonly getJournal: (conversationId: string) => Promise<Pick<TranscriptJournal, "captureReflectionSnapshot">>
  readonly store: Pick<ReflectionReservationStore, "tryReserve" | "readState" | "complete">
  readonly launch: (run: ReservedRun) => void
}

/** Timer seam; tests inject a deterministic scheduler. */
export interface DreamTriggerScheduler {
  schedule(fire: () => void, delayMs: number): unknown
  cancel(handle: unknown): void
}

const defaultScheduler: DreamTriggerScheduler = {
  schedule: (fire, delayMs) => {
    const timer = setTimeout(fire, delayMs)
    // An idle-detection timer must never keep the host process alive.
    timer.unref()
    return timer
  },
  cancel: (handle) => {
    clearTimeout(handle as Parameters<typeof clearTimeout>[0])
  },
}

export type DreamFireRejection =
  DreamGateRejection | "no_unreflected_content" | "no_session" | "aborted" | "parked" | "run_in_flight"

export type DreamFireOutcome =
  | { readonly fired: true; readonly runId: string; readonly status: "active" | "pending" }
  | { readonly fired: false; readonly rejection: DreamFireRejection }

export interface ManualDreamRequest {
  readonly focus?: string
  readonly conversationIds?: readonly string[]
  readonly targetDoc?: string
}

export interface DreamTriggerWiringOptions {
  /** Resolves the bound session for a host event; undefined means memory is not active there. */
  readonly resolveSession: (sessionId: string) => DreamTriggerSession | undefined
  /** Resolves a session by id for the manual path and the shutdown evaluator, with no user-activity gate. */
  readonly resolveSessionById: (sessionId: string) => DreamTriggerSession | undefined
  readonly resolveSettings: (identity: string) => DreamTriggerSettings
  /** opencode 세션이 지금 idle이고 처리할 입력이 없는지이다. 알 수 없으면 false이다(fail closed). */
  readonly isIdle: (sessionId: string) => Promise<boolean>
  readonly now?: () => number
  readonly scheduler?: DreamTriggerScheduler
  /** The memory work the shutdown drain awaits; each idle fire is tracked there as well. */
  readonly work?: InFlightReads
  readonly logger?: ComponentLogger
  readonly env?: NodeJS.ProcessEnv
}

export interface DreamTriggerWiring {
  /** turn이 정상으로 끝났다(senpi `agent_settled`). idle 타이머를 다시 건다. */
  settled(sessionId: string): void
  /** 새 입력, 압축, 세션 끝이다. 걸린 타이머를 지운다. */
  reset(sessionId: string): void
  /** 플러그인 정지의 처음이다. 모든 idle 타이머와 진행 중인 probe를 무효로 하고 새 무장을 막는다. shutdown evaluator는 그대로 쓴다. */
  close(): void
  /** IC-10 evaluator for the drain; the drain runs it only on quit, after the fixed steps. */
  shutdownEvaluator(): ShutdownEvaluator
  /** Manual entrypoint for /dream. Bypasses every automatic gate. */
  requestManualDream(sessionId: string, request?: ManualDreamRequest): Promise<DreamFireOutcome>
  /** Status-refresh entrypoint for system-token pressure; bypasses idle and transcript-volume gates. */
  requestPressureDream(sessionId: string): Promise<DreamFireOutcome>
  /** Resolves once every fire started so far has finished. */
  whenIdle(): Promise<void>
}

export function createDreamTriggerWiring(options: DreamTriggerWiringOptions): DreamTriggerWiring {
  const now = options.now ?? Date.now
  const scheduler = options.scheduler ?? defaultScheduler
  const timers = new Map<string, unknown>()
  const epochs = new Map<string, number>()
  const inFlight = new Set<Promise<void>>()
  let closed = false
  const launch = (
    session: DreamTriggerSession,
    origin: "idle" | "shutdown" | "manual" | "pressure",
    request: ManualDreamRequest & {
      readonly signal?: AbortSignal
      readonly deadlineAt?: number
    },
  ) =>
    fireDream({
      session,
      origin,
      settings: options.resolveSettings(session.identity),
      request,
      now,
      isStopping: () => isReflectionHostStopping(options.env ?? process.env),
      warnLaunchFailure: (error) =>
        options.logger?.warn("omo-senpi memory dream launch failed", { error: describe(error) }),
    })

  function track(task: () => Promise<void>): void {
    const promise = task()
      .catch((error: unknown) => {
        options.logger?.warn("omo-senpi memory dream trigger failed", { error: describe(error) })
      })
      .finally(() => {
        inFlight.delete(promise)
      })
    inFlight.add(promise)
    void options.work?.track(() => promise)
  }

  function cancelTimer(conversationId: string): void {
    epochs.set(conversationId, (epochs.get(conversationId) ?? 0) + 1)
    const handle = timers.get(conversationId)
    if (handle === undefined) return
    timers.delete(conversationId)
    scheduler.cancel(handle)
  }

  function arm(session: DreamTriggerSession): void {
    cancelTimer(session.conversationId)
    if (closed) return
    const settings = options.resolveSettings(session.identity)
    if (settings.idleMinutes <= 0) return
    const handle = scheduler.schedule(() => fire(session.conversationId), settings.idleMinutes * 60_000)
    timers.set(session.conversationId, handle)
  }

  function fire(conversationId: string): void {
    if (!timers.has(conversationId)) return
    timers.delete(conversationId)
    const epoch = epochs.get(conversationId) ?? 0
    track(async () => {
      const idle = await options.isIdle(conversationId).catch(() => false)
      // New input, a compaction or the session end arrived while the probe ran: this fire is stale.
      if (!idle || closed || (epochs.get(conversationId) ?? 0) !== epoch) return
      const session = options.resolveSession(conversationId)
      if (session === undefined || session.conversationId !== conversationId) return
      await launch(session, "idle", {})
    })
  }

  return {
    settled(sessionId: string): void {
      const session = options.resolveSession(sessionId)
      if (session === undefined) return
      arm(session)
    },

    reset(sessionId: string): void {
      cancelTimer(sessionId)
    },

    close(): void {
      closed = true
      for (const conversationId of [...timers.keys(), ...epochs.keys()]) cancelTimer(conversationId)
    },

    shutdownEvaluator(): ShutdownEvaluator {
      return async (input) => {
        if (input.signal.aborted) return
        const session = options.resolveSession(input.sessionId)
        if (session === undefined) return
        await launch(session, "shutdown", { signal: input.signal, deadlineAt: input.deadlineAt })
      }
    },

    async requestManualDream(sessionId: string, request: ManualDreamRequest = {}): Promise<DreamFireOutcome> {
      const session = options.resolveSessionById(sessionId)
      if (session === undefined) return { fired: false, rejection: "no_session" }
      return launch(session, "manual", request)
    },

    async requestPressureDream(sessionId: string): Promise<DreamFireOutcome> {
      const session = options.resolveSession(sessionId)
      if (session === undefined) return { fired: false, rejection: "no_session" }
      return launch(session, "pressure", {})
    },

    async whenIdle(): Promise<void> {
      while (inFlight.size > 0) await Promise.all([...inFlight])
    },
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
