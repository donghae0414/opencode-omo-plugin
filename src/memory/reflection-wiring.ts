// senpi omo-senpi `components/memory/wiring-runtime.ts`(identity별 runtime, journal, trigger 세션)와 `wiring.ts`의 settle 순서,
// stale holder 복구, bind 처리(oh-my-openagent ceec5ecc4b)를 opencode 훅에 연결한다. 연결 코드는 이 패키지의 MIT 코드이다.
// - settle(`experimental.idle`, senpi `agent_settled`): journal reconcile → facts → reflection(stale holder 복구, 세션마다 한 번의
//   reconcile, trigger 평가). facts는 `register.ts`가 journal 다음에 부른다.
// - 사용자 입력이 있는 세션만 자동 memory 작업을 한다(omo `userActivity`, `wiring.ts:311-315`). 이 프로세스에서 세션의 사용자 프롬프트를
//   받으면 그 세션이 활성이다.
// - settle 처리는 omo settle observer처럼 핸들러마다 2초 예산 안에서 기다린다(omo `extension/settle-observers.ts:4`). 예산이 끝나면
//   기다림만 끝나고, 분리된 reflection 실행은 계속된다.
// - 상태 저장(AGENTS.md 규칙 3): 압축 flag, 활성 세션, reconcile 기록은 omo처럼 메모리에 둔다.
// - launch가 읽는 부모 세션 사실은 그 run의 launch 범위(`launch-facts.ts`)에서만 온다(omo `wiring-runtime.ts:68`, `:249`).
// - dream(오너 결정 B3b-Q2, Q3): idle 타이머는 settle에서 걸고 입력·압축·세션 끝에서 지운다(omo `dream-trigger.ts`). pressure는 bind와 입력 뒤의
//   settle마다 본다(omo `wiring.ts:296-305`, `:386-395`, `:427`). shutdown dream은 플러그인을 끌 때의 drain 끝에서만 실행한다
//   (omo `wiring.ts:275-308`, `wiring-shutdown.ts`).
import { join } from "node:path"

import type { Plugin } from "@opencode/plugin"

import type { Notice } from "../goal/notice.ts"
import type { Settings } from "../options.ts"
import { logBindReconcileFailure } from "./bind-reconcile-log"
import type { ComponentLogger } from "./component-logger"
import { identityContext, type MemoryIdentityContext, type MemoryPendingLedger } from "./context"
import { InFlightReads } from "./core/compile/in-flight-reads"
import { TranscriptJournal } from "./core/journal/store"
import { createDreamTriggerWiring, resolveDreamTriggerSettings, type DreamFireOutcome, type DreamTriggerScheduler, type DreamTriggerSession, type ManualDreamRequest } from "./dream-trigger"
import { runDoctorReflectionLockFix } from "./commands/doctor-lock-fix"
import { createMemoryMaintenance } from "./memory-maintenance"
import { runMemorySessionShutdown } from "./memory-shutdown"
import { resolveAgentReflectionSettings } from "./reflection-settings"
import { createPressureDreamAdmission } from "./pressure-dream-admission"
import { createShutdownDrain, shutdownDeadlineAt } from "./shutdown-drain"
import { createIdentityRuntime, type MemoryIdentityRuntime } from "./identity-runtime"
import { createMemoryJournalWiring, type MemoryJournalWiring } from "./journal-wiring"
import { currentLaunchScope, withLaunchScope } from "./launch-facts"
import { registerMemoryUsage } from "./memory-usage-wiring"
import { otherPluginIDs } from "./reflection-child"
import { createMemoryReflectionLive } from "./reflection-live"
import { reconcileThroughStaleLockReaper, recoverStaleReflectionHolder } from "./reflection-stale-active"
import { createMemoryUserActivity } from "./user-activity"
import type { MemorySessions } from "./sessions.ts"
import { resolveMemorySessionModel, resolveParentCacheReusable, resolveParentContextTokens } from "./session-context-resolver"
import { registerSkillsUsage } from "./skills-usage-wiring"
import { createReflectionTriggerWiring, resolveReflectionTriggerConfig } from "./trigger-wiring"
import { memoryConfig } from "./worker/config"
import { createModelRegistry } from "./worker/model-registry"

/** omo `extension/settle-observers.ts` `SETTLE_OBSERVER_BUDGET_MS`이다. */
export const SETTLE_OBSERVER_BUDGET_MS = 2_000

const settleBudget = () => AbortSignal.timeout(SETTLE_OBSERVER_BUDGET_MS)

/** omo `wiring.ts` `untilAborted`처럼 작업이 끝나거나 signal이 끝날 때까지 기다린다. 끝나지 않은 작업의 오류는 로그만 남긴다. */
async function untilAborted(work: Promise<void>, signal: AbortSignal, logger: ComponentLogger): Promise<void> {
  const settled = work.catch((error: unknown) => {
    if (!signal.aborted) throw error
    logger.warn("omo-senpi memory settle work failed after its budget", { error: error instanceof Error ? error.message : String(error) })
  })
  if (signal.aborted) return
  const aborted = new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
  await Promise.race([settled, aborted])
}

type Context = {
  readonly session: Pick<Plugin.Context["session"], "get" | "context">
  readonly model: Pick<Plugin.Context["model"], "list">
  readonly plugin: Pick<Plugin.Context["plugin"], "list">
}

export function createMemoryReflectionWiring(
  ctx: Context,
  deps: {
    readonly sessions: Pick<MemorySessions, "get" | "peek">
    readonly settings: Pick<Settings, "categories" | "excludeModels" | "memory">
    readonly directory: string
    readonly pluginID: string
    readonly notify: (sessionID: string, notice: Notice) => Promise<void>
    readonly logger: ComponentLogger
    /** facts 추출기이다. 종료 drain이 마지막 delta를 큐에 넣고(`compacting`) 실행 중인 추출을 멈춘다(`stop`). */
    readonly facts?: { compacting(sessionID: string): Promise<void>; stop(): Promise<void> }
    /** 세션이 지금 idle인지이다. 알 수 없으면 false이다(dream idle 타이머의 재확인). */
    readonly isIdle: (sessionID: string) => Promise<boolean>
    /** 커밋된 system/ 추정이 pressure 목표(0.8 x compile_warn_tokens)에 닿았는지이다. */
    readonly pressureReached: (sessionID: string) => Promise<boolean>
    readonly now?: () => number
    /** 테스트만 넘긴다. dream idle 타이머의 스케줄러이다. */
    readonly dreamScheduler?: DreamTriggerScheduler
  },
) {
  const now = deps.now ?? Date.now
  const loadConfig = () => memoryConfig(deps.settings)
  const live = createMemoryReflectionLive({ notify: deps.notify, logger: deps.logger })
  const runtimes = new Map<string, MemoryIdentityRuntime>()
  const journals = new Map<string, MemoryJournalWiring>()
  const ledgers = new Map<string, MemoryPendingLedger>()
  const userActivity = createMemoryUserActivity()
  /** 이 프로세스에서 memory가 다룬 세션이다. 플러그인을 끌 때 세션마다 drain한다(omo는 세션마다 `session_shutdown`). */
  const known = new Set<string>()
  const work = new InFlightReads()
  // omo `wiring.ts:249-263`. Kibitzer sidecar가 없으므로 `ownedSidecars`는 없다. host sweep은 CI에서 끄고, 다른 identity는
  // 플러그인 전역 memory 설정으로 정리한다(omo는 사용자 층 설정, 이 플러그인의 설정은 하나뿐이다).
  const maintenance = createMemoryMaintenance({
    isLiveSession: (sessionID) => known.has(sessionID),
    memorySettings: () => deps.settings.memory,
    reflectionEnabled: (context) => resolveAgentReflectionSettings(deps.settings.memory, context.identity).enabled,
    hostSweep: () => (process.env.CI !== undefined ? undefined : { settings: deps.settings.memory }),
    logger: deps.logger,
    now,
  })
  const staleLockNoticesShown = new Set<string>()
  const staleHolderReconciles = new Set<string>()
  const memoryUsage = registerMemoryUsage({ resolveCwd: () => deps.directory, logger: deps.logger })
  const skillsUsage = registerSkillsUsage({ resolveCwd: () => deps.directory, logger: deps.logger })

  const messages = (sessionID: string) => ctx.session.context({ sessionID })
  const parentSession = (): string | undefined => currentLaunchScope()?.sessionId
  const parent = async <T>(read: (sessionID: string) => Promise<T>): Promise<T | undefined> => {
    const sessionID = parentSession()
    return sessionID === undefined ? undefined : read(sessionID)
  }

  const runtimeFor = (identity: MemoryIdentityContext): MemoryIdentityRuntime => {
    const cached = runtimes.get(identity.identity)
    if (cached !== undefined) return cached
    const runtime = createIdentityRuntime(identity, {
      loadConfig,
      cwd: () => deps.directory,
      resolveModelRegistry: async () => createModelRegistry((await ctx.model.list({ location: { directory: deps.directory } })).data),
      resolveSessionModel: () =>
        parent(async (sessionID) => resolveMemorySessionModel(await ctx.session.get({ sessionID }), await messages(sessionID))),
      resolveParentContextTokens: () => parent(async (sessionID) => resolveParentContextTokens(await messages(sessionID))),
      resolveParentCacheReusable: async () => (await parent(async (sessionID) => resolveParentCacheReusable(await messages(sessionID)))) ?? false,
      resolveParentSessionId: async () => parentSession(),
      resolveOtherPlugins: () => otherPluginIDs(ctx.plugin, deps.pluginID),
      liveSession: () => live.currentSession(),
      logger: deps.logger,
    })
    runtimes.set(identity.identity, runtime)
    return runtime
  }

  const journalFor = (identity: MemoryIdentityContext): MemoryJournalWiring => {
    const cached = journals.get(identity.identity)
    if (cached !== undefined) return cached
    const journal = createMemoryJournalWiring({ identityPaths: identity.identityPaths, logger: deps.logger })
    journals.set(identity.identity, journal)
    return journal
  }

  const ledgerFor = (sessionID: string): MemoryPendingLedger => {
    const known = ledgers.get(sessionID)
    if (known !== undefined) return known
    const ledger: MemoryPendingLedger = { pendingCompaction: false }
    ledgers.set(sessionID, ledger)
    return ledger
  }

  const contextOf = (sessionID: string) => {
    const session = deps.sessions.peek(sessionID)
    return session === undefined ? undefined : identityContext(session)
  }

  const trigger = createReflectionTriggerWiring({
    resolveSession: (sessionID) => {
      const identity = userActivity.has(sessionID) ? contextOf(sessionID) : undefined
      if (identity === undefined) return undefined
      const runtime = runtimeFor(identity)
      return {
        conversationId: sessionID,
        ledger: ledgerFor(sessionID),
        enabled: resolveReflectionTriggerConfig(deps.settings.memory, identity.identity).enabled,
        engine: {
          evaluate: async (conversationId, event, signal) => {
            signal?.throwIfAborted()
            const result = await runtime.store.evaluate(conversationId, event)
            if (result?.status === "active") {
              const run = result.run
              void withLaunchScope({ conversationIds: run.request.conversationIds, sessionId: sessionID }, () => runtime.launch(run))
            }
            return result
          },
        },
      }
    },
    logger: deps.logger,
  })

  const dreamSessionById = (sessionID: string): DreamTriggerSession | undefined => {
    const identity = contextOf(sessionID)
    if (identity === undefined) return undefined
    const runtime = runtimeFor(identity)
    return {
      conversationId: sessionID,
      identity: identity.identity,
      identityPaths: identity.identityPaths,
      getJournal: async (conversationId) => new TranscriptJournal({ journalDir: join(identity.identityPaths.transcripts, conversationId) }),
      store: runtime.store,
      launch: (run) => void runtime.launch(run, sessionID),
    }
  }
  // omo `dream-runtime-wiring.ts`: 자동 dream은 사용자 입력이 있는 세션만, 수동 /dream은 입력 조건 없이 한다.
  const dream = createDreamTriggerWiring({
    resolveSession: (sessionID) => (userActivity.has(sessionID) ? dreamSessionById(sessionID) : undefined),
    resolveSessionById: dreamSessionById,
    resolveSettings: (identity) => resolveDreamTriggerSettings(deps.settings.memory, identity),
    isIdle: deps.isIdle,
    now,
    work,
    ...(deps.dreamScheduler === undefined ? {} : { scheduler: deps.dreamScheduler }),
    logger: deps.logger,
  })
  const pressure = createPressureDreamAdmission({
    request: (sessionID) => dream.requestPressureDream(sessionID),
    reached: (sessionID) => deps.pressureReached(sessionID),
    work,
    logger: deps.logger,
  })
  const flushUsage = async (signal?: AbortSignal): Promise<void> => {
    for (const tracker of [...skillsUsage.trackers.values(), ...memoryUsage.trackers.values()]) {
      if (signal?.aborted === true) return
      await tracker.flush(signal)
    }
  }
  const shutdownDrain = createShutdownDrain({
    logger: deps.logger,
    steps: {
      flushJournal: async (sessionID, signal) => {
        const identity = contextOf(sessionID)
        if (identity === undefined) return
        await journalFor(identity).journalFor(sessionID).flush(signal)
      },
      enqueueFinalDelta: async (sessionID, signal) => {
        if (contextOf(sessionID) === undefined || signal.aborted) return
        await deps.facts?.compacting(sessionID)
      },
      flushSkillsUsage: async (_sessionID, signal) => {
        if (signal.aborted) return
        await flushUsage(signal)
      },
    },
  })
  shutdownDrain.registerEvaluator(dream.shutdownEvaluator())

  // The identity-wide recovery pass walks every run directory the identity kept, so it can outlast the settle
  // budget. Awaited on the turn end it cost every turn that budget and was cancelled before it could record
  // success, so the next turn started it again (#12355). It runs beside the turn instead: once per session,
  // cancelled only when the session is rebound or shut down, and the shutdown drain awaits the retired pass so a
  // durable transition it already admitted finishes. It is incremental: it returns at once while no run directory
  // or reservation file changed since a pass that left nothing to reconcile.
  // Off the turn's budget it waits for the reflection-scheduler lock rather than deferring: the settle's own status
  // reads hold that lock as it starts, and a deferred pass would still count as the session's one reconcile.
  const sessionReconciles = new Map<string, { readonly controller: AbortController; readonly done: Promise<void> }>()
  const startSessionReconcile = (sessionID: string, identity: MemoryIdentityContext): void => {
    if (sessionReconciles.has(sessionID)) return
    const controller = new AbortController()
    const { signal } = controller
    const done = userActivity
      .reconcileOnce(sessionID, async () => {
        try {
          await reconcileThroughStaleLockReaper({
            runtimeDir: identity.identityPaths.runtime,
            reconcile: () =>
              runtimeFor(identity).reconcile(signal, { skipUnchanged: true, onContention: "wait", callerSessionId: sessionID }),
          })
          signal.throwIfAborted()
        } catch (error) {
          signal.throwIfAborted()
          logBindReconcileFailure(deps.logger, error)
        }
      })
      .catch((error: unknown) => {
        // A retired session's pass is not a failure: the next bind or turn retries from durable state.
        if (signal.aborted) return
        deps.logger.warn("omo-senpi memory reflection reconciliation failed after a turn", {
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        if (sessionReconciles.get(sessionID)?.controller === controller) sessionReconciles.delete(sessionID)
      })
    sessionReconciles.set(sessionID, { controller, done })
    // Off the hook's promise, so the hook tracker no longer sees it; the drain's final work settle still must (#11135).
    void work.track(() => done)
  }
  const retireSessionReconcile = (sessionID: string): Promise<void> | undefined => {
    const flight = sessionReconciles.get(sessionID)
    if (flight === undefined) return undefined
    sessionReconciles.delete(sessionID)
    flight.controller.abort(new DOMException("Memory session retired", "AbortError"))
    return flight.done
  }

  // Session-start reconciliation runs once per session, so a holder that died after it would keep
  // the reflection lock for good (#10377). Each later turn settles a provably dead holder, and shows
  // a holder whose liveness cannot be proven once per session and run.
  const recoverStaleHolderAfterTurn = async (sessionID: string, identity: MemoryIdentityContext, signal?: AbortSignal) => {
    if (!userActivity.has(sessionID) || !userActivity.hasReconciled(sessionID)) return
    let attemptedKey: string | undefined
    try {
      const recovery = await recoverStaleReflectionHolder({
        reflectionDir: identity.identityPaths.reflection,
        reconcile: () => runtimeFor(identity).reconcile(signal, { waitPolicy: "none", callerSessionId: sessionID }),
        shouldReconcile: (runId) => {
          signal?.throwIfAborted()
          const key = `${sessionID}:${runId}`
          if (staleHolderReconciles.has(key)) return false
          attemptedKey = key
          return true
        },
      })
      if (attemptedKey !== undefined) staleHolderReconciles.add(attemptedKey)
      if (recovery.notice === undefined || recovery.verdict.state === "none") return
      const key = `${sessionID}:${recovery.verdict.runId}`
      if (staleLockNoticesShown.has(key)) return
      staleLockNoticesShown.add(key)
      live.currentSession()?.ui?.notify(recovery.notice, "warning")
    } catch (error) {
      signal?.throwIfAborted()
      deps.logger.warn("omo-senpi memory could not check the reflection lock holder", {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return {
    /** 사용자 프롬프트를 받은 세션이다. 처음이면 journal을 reconcile하고 live로 bind한다(omo `afterBind`). */
    async prompted(sessionID: string): Promise<void> {
      const session = await deps.sessions.get(sessionID)
      if (session === undefined) return
      const identity = identityContext(session)
      known.add(sessionID)
      if (userActivity.has(sessionID)) return
      userActivity.accept(sessionID)
      // omo `wiring.ts:421` `afterBind`의 `maintenance.schedule(identity)`이다.
      maintenance.schedule(identity)
      await journalFor(identity).reconcileSession(sessionID, await messages(sessionID))
      await live.bind(sessionID, identity)
      // omo `wiring.ts:427`: bind 때의 pressure는 세션이 이미 입력을 받았을 때만 요청한다. 이 플러그인은 첫 입력에서 bind한다.
      // omo는 bind의 status refresh가 추정을 보고 요청한다(`status.ts:102-108`). 여기는 같은 추정으로 본다.
      pressure.checkAfterSettle(sessionID)
    },
    /** 새 입력이다(automation과 goal 프롬프트 포함, senpi `input`·`agent_start`). dream idle 타이머를 지운다. */
    input(sessionID: string): void {
      dream.reset(sessionID)
    },
    /** journal에 세션의 대화를 넣는다. settle과 압축 직전에 부른다. */
    async journal(sessionID: string): Promise<void> {
      const identity = contextOf(sessionID) ?? (await deps.sessions.get(sessionID).then((session) => (session === undefined ? undefined : identityContext(session))))
      if (identity === undefined) return
      known.add(sessionID)
      const signal = settleBudget()
      await untilAborted(journalFor(identity).reconcileSession(sessionID, await messages(sessionID), signal).then(() => undefined), signal, deps.logger)
    },
    /** 정상으로 끝난 turn 뒤의 reflection 처리이다(omo `onSettled`의 reflection 부분과 trigger). */
    async settled(sessionID: string): Promise<void> {
      const identity = contextOf(sessionID)
      if (identity === undefined || !userActivity.has(sessionID)) return
      const signal = settleBudget()
      // omo `wiring.ts:382-398`: settle은 stale holder 확인만 기다린다. 복구 pass는 여기서 시작하고 기다리지 않는다(#12355).
      try {
        await untilAborted(recoverStaleHolderAfterTurn(sessionID, identity, signal), signal, deps.logger)
      } finally {
        // pressure 확인은 stale holder 확인의 결과와 상관없이 실행한다(#15915).
        // `identityContext`는 부를 때마다 새 객체를 만든다. 같은 identity인지는 id로 비교한다(omo는 같은 객체를 다시 줌).
        if (contextOf(sessionID)?.identity === identity.identity && userActivity.has(sessionID)) {
          pressure.checkAfterSettle(sessionID)
          startSessionReconcile(sessionID, identity)
        }
      }
      // omo에서 trigger wiring은 자기 settle observer(따로 2초 예산)이다.
      await trigger.settled(sessionID, settleBudget())
      // omo `dream-trigger.ts`의 `agent_settled` 핸들러이다.
      dream.settled(sessionID)
    },
    compacted(sessionID: string): void {
      trigger.compacted(sessionID)
      dream.reset(sessionID)
    },
    /** `/doctor --fix [--dry-run]`이다(omo `wiring-static.ts:279-292`). 그 세션 identity의 reflection 잠금을 검사하고 복구한다. */
    async reflectionLockFix(sessionID: string, options: { readonly dryRun: boolean }): Promise<readonly string[]> {
      const session = await deps.sessions.get(sessionID)
      if (session === undefined) throw new Error("no bound memory session")
      const identity = identityContext(session)
      const runtime = runtimeFor(identity)
      return runDoctorReflectionLockFix(identity, {
        dryRun: options.dryRun,
        settle: () => runtime.reconcile(undefined, { waitPolicy: "none", callerSessionId: sessionID }),
      })
    },
    /** `/dream`이다(omo `wiring-static.ts:327` `dreamSink.request`). 모든 자동 gate를 건너뛴다. */
    requestDream(sessionID: string, request: ManualDreamRequest): Promise<DreamFireOutcome> {
      return dream.requestManualDream(sessionID, request)
    },
    /** `/reflect`이다(omo `wiring-static.ts:294-326` `reflectionSink.request`). 사용자 입력 조건 없이 그 세션 identity에 바로 예약한다. */
    async requestReflection(sessionID: string, request: ManualReflectionRequest): Promise<ManualReflectionReceipt> {
      const session = await deps.sessions.get(sessionID)
      if (session === undefined) throw new Error("no bound memory session")
      const identity = identityContext(session)
      const runtime = runtimeFor(identity)
      const result = await runtime.store.evaluate(sessionID, {
        kind: "manual",
        ...(request.focus === undefined ? {} : { focus: request.focus }),
        ...(request.recentN === undefined ? {} : { recentN: request.recentN }),
        ...(request.conversationIds === undefined ? {} : { conversationIds: request.conversationIds }),
      })
      if (result === null) throw new Error("reflection reservation rejected")
      if (result.status === "parked") throw new Error("manual reflection must bypass the park gate")
      if (result.status === "active") {
        void runtime.launch(result.run, sessionID)
        return { disposition: "reserved", runId: result.run.runId }
      }
      // The lock may be held by a run whose host died after this session reconciled (#10377).
      const recovery = await recoverStaleReflectionHolder({
        reflectionDir: identity.identityPaths.reflection,
        reconcile: () => runtime.reconcile(undefined, { callerSessionId: sessionID }),
      })
      return {
        disposition: "pending",
        runId: result.run.runId,
        ...(recovery.recoveredRunId === undefined ? {} : { recoveredRunId: recovery.recoveredRunId }),
        ...(recovery.notice === undefined ? {} : { stuck: recovery.notice }),
      }
    },
    toolCall(sessionID: string, tool: string, input: unknown): void {
      const identity = contextOf(sessionID)
      if (identity === undefined) return
      const payload = { toolName: tool, input }
      memoryUsage.onToolCall(identity, payload)
      skillsUsage.onToolCall(identity, payload)
    },
    completionApi: live.completionApi,
    forget(sessionID: string): void {
      const identity = contextOf(sessionID)
      if (identity !== undefined) journals.get(identity.identity)?.release(sessionID)
      live.retire(sessionID)
      void retireSessionReconcile(sessionID)
      ledgers.delete(sessionID)
      userActivity.reset(sessionID)
      dream.reset(sessionID)
      known.delete(sessionID)
    },
    /**
     * 서버가 플러그인을 끌 때이다(senpi quit). 세션마다 omo 종료 drain을 reason "quit"으로 실행한다. journal flush, facts 취소와
     * 마지막 delta, usage ledger flush, shutdown dream 순서이고 모두 하나의 1500 ms 기한 안이다. dream과 reflection 자식은 분리되어
     * 서버가 끝난 뒤에도 산다.
     */
    async stop(): Promise<void> {
      // 리뷰 m2: drain이 journal flush나 facts 취소를 기다리는 동안 idle dream이 먼저 예약되지 않게 처음에 모두 막는다.
      dream.close()
      let factsStop: Promise<void> | undefined
      const cancelFacts = () => (factsStop ??= deps.facts?.stop() ?? Promise.resolve())
      const sessionIDs = [...known]
      if (sessionIDs.length === 0) {
        maintenance.dispose()
        await flushUsage()
        await cancelFacts()
        return
      }
      const deadlineAt = shutdownDeadlineAt(now)
      const launches = { settled: () => Promise.all([...runtimes.values()].map((runtime) => runtime.settled())).then(() => undefined) }
      await Promise.all(sessionIDs.map((sessionID) =>
        runMemorySessionShutdown(
          {
            shutdownDrain,
            maintenance,
            launches,
            work,
            cancelFacts,
            resetSession: (id) => { userActivity.reset(id); dream.reset(id) },
            // omo `wiring.ts` `onSessionShutdown`: 분리된 복구 pass를 먼저 취소한다. drain이 그 pass가 시작한 전이를 끝내게 한다.
            reconciling: retireSessionReconcile(sessionID),
          },
          { reason: "quit", sessionId: sessionID, deadlineAt, now },
        )))
    },
    /** 테스트만 쓴다. 이 프로세스에서 시작한 trigger 평가, dream 요청과 launch가 끝날 때까지 기다린다. */
    async settledAll(): Promise<void> {
      await work.settled()
      await dream.whenIdle()
      await Promise.all([...runtimes.values()].map((runtime) => runtime.settled()))
    },
  }
}

export type MemoryReflectionWiring = ReturnType<typeof createMemoryReflectionWiring>

/** omo `commands/types.ts`의 `ManualReflectionRequest`이다. */
export interface ManualReflectionRequest {
  readonly focus?: string
  readonly recentN?: number
  readonly conversationIds?: readonly string[]
}

/** omo `commands/types.ts`의 `ReflectionRequestReceipt`이다. */
export interface ManualReflectionReceipt {
  readonly disposition: "reserved" | "pending"
  readonly runId: string
  readonly recoveredRunId?: string
  readonly stuck?: string
}
