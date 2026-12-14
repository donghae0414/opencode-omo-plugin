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
import type { Plugin } from "@opencode/plugin"

import type { Notice } from "../goal/notice.ts"
import type { Settings } from "../options.ts"
import { logBindReconcileFailure } from "./bind-reconcile-log"
import type { ComponentLogger } from "./component-logger"
import { identityContext, type MemoryIdentityContext, type MemoryPendingLedger } from "./context"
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
  },
) {
  const loadConfig = () => memoryConfig(deps.settings)
  const live = createMemoryReflectionLive({ notify: deps.notify, logger: deps.logger })
  const runtimes = new Map<string, MemoryIdentityRuntime>()
  const journals = new Map<string, MemoryJournalWiring>()
  const ledgers = new Map<string, MemoryPendingLedger>()
  const userActivity = createMemoryUserActivity()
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
      if (userActivity.has(sessionID)) return
      userActivity.accept(sessionID)
      await journalFor(identity).reconcileSession(sessionID, await messages(sessionID))
      await live.bind(sessionID, identity)
    },
    /** journal에 세션의 대화를 넣는다. settle과 압축 직전에 부른다. */
    async journal(sessionID: string): Promise<void> {
      const identity = contextOf(sessionID) ?? (await deps.sessions.get(sessionID).then((session) => (session === undefined ? undefined : identityContext(session))))
      if (identity === undefined) return
      const signal = settleBudget()
      await untilAborted(journalFor(identity).reconcileSession(sessionID, await messages(sessionID), signal).then(() => undefined), signal, deps.logger)
    },
    /** 정상으로 끝난 turn 뒤의 reflection 처리이다(omo `onSettled`의 reflection 부분과 trigger). */
    async settled(sessionID: string): Promise<void> {
      const identity = contextOf(sessionID)
      if (identity === undefined || !userActivity.has(sessionID)) return
      const signal = settleBudget()
      const reflectionSettle = async (): Promise<void> => {
        await recoverStaleHolderAfterTurn(sessionID, identity, signal)
        await userActivity.reconcileOnce(sessionID, async () => {
          try {
            await reconcileThroughStaleLockReaper({
              runtimeDir: identity.identityPaths.runtime,
              reconcile: () => runtimeFor(identity).reconcile(signal, { callerSessionId: sessionID }),
            })
            signal.throwIfAborted()
          } catch (error) {
            signal.throwIfAborted()
            logBindReconcileFailure(deps.logger, error)
          }
        })
      }
      await untilAborted(reflectionSettle(), signal, deps.logger)
      // omo에서 trigger wiring은 자기 settle observer(따로 2초 예산)이다.
      await trigger.settled(sessionID, settleBudget())
    },
    compacted(sessionID: string): void {
      trigger.compacted(sessionID)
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
      ledgers.delete(sessionID)
      userActivity.reset(sessionID)
    },
    /** 플러그인을 끌 때 usage ledger를 flush한다(omo shutdown drain). 실행 중인 reflection 자식은 분리되어 계속 산다. */
    async stop(): Promise<void> {
      await Promise.all([...memoryUsage.trackers.values(), ...skillsUsage.trackers.values()].map((tracker) => tracker.flush()))
    },
    /** 테스트만 쓴다. 이 프로세스에서 시작한 trigger 평가와 launch가 끝날 때까지 기다린다. */
    async settledAll(): Promise<void> {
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
