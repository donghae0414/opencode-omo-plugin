// senpi omo-senpi `components/memory/identity-runtime.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 설정은 이 플러그인의 옵션(`worker/config.ts`)이다. 호스트 포트(모델 목록, 세션 모델, context)는 opencode API를 쓰므로 Promise이다.
// - sandbox 쓰기 허용은 senpi agent 디렉터리 대신 opencode 데이터·상태·캐시 디렉터리이다(`opencodeStateDirs`). opencode는 이 디렉터리를
//   cwd로 다시 찾지 않으므로 omo의 agent 디렉터리 환경 변수 고정(#8595)은 필요 없다.
// - launch scope(`launch-facts.ts`)는 사실 스냅샷 대신 부모 세션 id를 담는다. trigger가 아닌 launch와 reconcile은 부르는 세션을 명시적으로 받는다.
import { dirname, join } from "node:path"

import { stat } from "./core/fs/resilient"
import { userHomeDir } from "./core/identity/home-directory"

import { ReflectionReservationStore } from "./core/reflection/reservation"
import { TranscriptJournal } from "./core/journal/store"
import { sanitizeToSlug, type MemoryIdentity } from "./core/identity/resolve"
import { type ReservedRun } from "./core/reflection/machine"
import type { SenpiModelRegistryPort, SenpiModelPort } from "./worker/category/types"

import type { ComponentLogger } from "./component-logger"
import { ensureIdentityRuntimeDirs, type MemoryIdentityContext } from "./context"
import type { MemoryConfigResult } from "./worker/config"
import { createReflectionRunIdFactory } from "./reflection-run-id"
import { buildSandboxTransform, type SandboxPolicy, type SandboxTransform } from "./sandbox"
import { currentLaunchScope, scopeForRun, withLaunchScope } from "./launch-facts"
import { resolveAgentReflectionSettings } from "./reflection-settings"
import { resolveReflectionTriggerConfig } from "./trigger-wiring"
import {
  SenpiSubprocessRunner,
  reconcileReflectionRuns,
  type ReflectionLiveSession,
  type ReflectionReservationPort,
  type ReflectionSessionModel,
} from "./worker"
import type { ReflectionSpawnArgs } from "./worker"

export interface MemoryIdentityRuntimeDeps {
  readonly loadConfig: (options: { readonly cwd?: string }) => MemoryConfigResult
  readonly cwd: () => string
  readonly resolveModelRegistry: () => Promise<SenpiModelRegistryPort<SenpiModelPort> | undefined>
  readonly resolveSessionModel?: () => Promise<ReflectionSessionModel | undefined>
  readonly resolveParentContextTokens?: () => Promise<number | undefined>
  readonly resolveParentSessionId?: () => Promise<string | undefined>
  readonly resolveParentCacheReusable?: () => Promise<boolean>
  readonly resolveOtherPlugins?: () => Promise<readonly string[]>
  readonly liveSession?: () => ReflectionLiveSession | undefined
  readonly logger?: ComponentLogger
  /** opencode 상태 디렉터리이다(데이터, 상태, 캐시, DB). sandbox가 자식에게 쓰기를 허용한다. */
  readonly resolveAgentDirs?: () => readonly string[]
}

export interface MemoryIdentityRuntime {
  readonly identity: MemoryIdentityContext
  readonly store: ReflectionReservationStore
  readonly reservationPort: ReflectionReservationPort
  readonly runner: SenpiSubprocessRunner
  /** `callerSessionId`는 launch를 부르는 세션이다. run의 대화에 들어 있을 때만 부모로 쓴다(`launch-facts.ts`). */
  launch(run: ReservedRun, callerSessionId?: string): Promise<void>
  reconcile(signal?: AbortSignal, options?: MemoryReconcileOptions): Promise<void>
  /** Resolves once every launch started in this process has returned (a detached child may still be running). */
  settled(): Promise<void>
}

/**
 * How one reconcile pass meets a held reflection-scheduler lock, and whether it may skip unchanged state.
 * `onContention: "defer"` (the default) skips what the lock guards, so a pass on a turn's budget never waits on
 * another holder; `wait` takes the lock's bounded wait instead, for a pass that runs beside the turn and would
 * otherwise lose to the settle's own short reads (#12355). `skipUnchanged` returns at once when the last pass left
 * every run directory reconciled and no run directory or reservation file changed since. `waitPolicy: "none"` (the
 * per-turn pass) never waits on a run's deadline.
 */
export interface MemoryReconcileOptions {
  readonly skipUnchanged?: boolean
  readonly waitPolicy?: "deadline" | "none"
  readonly onContention?: "defer" | "wait"
  /** reconcile을 부르는 세션이다. reconcile이 시작하는 launch는 이 세션이 그 run의 대화일 때만 부모로 쓴다. */
  readonly callerSessionId?: string
}

function asMemoryIdentity(context: MemoryIdentityContext): MemoryIdentity {
  return {
    id: context.identity,
    safeSlug: sanitizeToSlug(context.identity),
    paths: context.identityPaths,
  }
}

export function createIdentityRuntime(
  identity: MemoryIdentityContext,
  deps: MemoryIdentityRuntimeDeps,
): MemoryIdentityRuntime {
  const settings = deps.loadConfig({ cwd: deps.cwd() }).config.memory
  const reflection = resolveAgentReflectionSettings(settings, identity.identity)
  const store = new ReflectionReservationStore({
    identity: asMemoryIdentity(identity),
    config: resolveReflectionTriggerConfig(settings, identity.identity),
    getJournal: async (conversationId: string) =>
      new TranscriptJournal({ journalDir: `${identity.identityPaths.transcripts}/${conversationId}` }),
    createRunId: createReflectionRunIdFactory({ identityPaths: identity.identityPaths }),
  })

  let sandboxState: { readonly transform: SandboxTransform } | undefined
  // A deferred bwrap probe can degrade one spawn and not the next, so the state is reported per
  // spawn, but only when it changes: degraded spawns log once per distinct warning (a new probe reason warns
  // again), never once per spawn, and the first usable spawn after them logs the recovery.
  let reportedSandboxWarning: string | undefined
  const reportSandboxState = (transform: SandboxTransform, runId: string | undefined): void => {
    const warning = transform.warning
    if (warning === reportedSandboxWarning) return
    if (warning !== undefined) {
      deps.logger?.warn("memory reflection sandbox degraded", { identity: identity.identity, runId, warning })
    } else {
      deps.logger?.info("memory reflection sandbox restored", { identity: identity.identity, runId })
    }
    reportedSandboxWarning = warning
  }
  const resolveAgentDirs = deps.resolveAgentDirs ?? (() => opencodeStateDirs(process.env))
  const lazySandbox = async (spawnArgs: ReflectionSpawnArgs): Promise<ReflectionSpawnArgs> => {
    if (sandboxState === undefined) {
      const agentDirs = resolveAgentDirs()
      const transform = buildSandboxTransform({
        policy: reflection.sandbox as SandboxPolicy,
        worktreeDir: identity.identityPaths.worktrees,
        gitCommonDir: identity.identityPaths.repo,
        payloadPaths: [identity.identityPaths.transcripts],
        runtimeWrites: [
          identity.identityPaths.reflectionSessions,
          identity.identityPaths.reflection,
          ...agentDirs,
          ...(process.env.XDG_CONFIG_HOME === undefined ? [] : [process.env.XDG_CONFIG_HOME]),
        ],
        command: spawnArgs.command,
        env: spawnArgs.env,
      })
      sandboxState = { transform }
    }
    const transformed = await sandboxState.transform(spawnArgs)
    reportSandboxState(sandboxState.transform, spawnArgs.runId)
    return transformed
  }

  const runner = new SenpiSubprocessRunner({
    identity: asMemoryIdentity(identity),
    memoryRoot: dirname(dirname(identity.durableRoot)),
    reservation: store,
    logger: deps.logger,
    resolveModelRegistry: deps.resolveModelRegistry,
    ...(deps.resolveSessionModel === undefined ? {} : { resolveSessionModel: deps.resolveSessionModel }),
    ...(deps.resolveParentContextTokens === undefined
      ? {}
      : { resolveParentContextTokens: deps.resolveParentContextTokens }),
    ...(deps.resolveParentSessionId === undefined ? {} : { resolveParentSessionId: deps.resolveParentSessionId }),
    ...(deps.resolveParentCacheReusable === undefined
      ? {}
      : { resolveParentCacheReusable: deps.resolveParentCacheReusable }),
    ...(deps.resolveOtherPlugins === undefined ? {} : { resolveOtherPlugins: deps.resolveOtherPlugins }),
    loadConfig: (options) => deps.loadConfig(options ?? {}),
    cwd: deps.cwd(),
    sandbox: lazySandbox,
    getTranscriptState: async (conversationId) =>
      new TranscriptJournal({ journalDir: join(identity.identityPaths.transcripts, conversationId) }).getState(),
    ...(deps.liveSession === undefined ? {} : { liveSession: deps.liveSession }),
  })
  // #7012: identities created before newer layout entries never got runtime/reflection-sessions
  // (and other runtime dirs), and the lazy sandbox binds them writable, so bwrap died with
  // "Can't find source path". Backfill every identity runtime dir once per runtime, before the
  // runner can build the sandbox or spawn. Ported from #7236 by @AceRothstein71.
  // A failed backfill must never be cached: forget it so the next launch retries, tell the user
  // why in plain words with the next step, and still launch (the sandbox creates each directory it
  // binds itself, so reflection keeps working for every directory that can exist).
  let runtimeDirsReady: Promise<void> | undefined
  const ensureRuntimeDirsOnce = (): Promise<void> => {
    runtimeDirsReady ??= ensureIdentityRuntimeDirs(identity.identityPaths).catch((error: unknown) => {
      runtimeDirsReady = undefined
      deps.logger?.warn(
        `memory reflection could not create its runtime directories under ${identity.identityPaths.root}: ${describe(error)}. Check that this directory is writable (permissions, free disk space); reflection keeps running and retries on the next run.`,
      )
    })
    return runtimeDirsReady
  }
  const inFlight = new Set<Promise<void>>()
  // Every launch runs in a scope bound to ITS run (launch-facts.ts): a trigger's own scope is kept
  // when it is for this run; a queued follow-up or a reconcile gets a fresh scope of its own.
  const launch = (run: ReservedRun, callerSessionId?: string): Promise<void> => {
    const scope = currentLaunchScope()
    const owned = scope !== undefined && sameConversations(scope.conversationIds, run.request.conversationIds)
    return owned
      ? launchInScope(run)
      : withLaunchScope(scopeForRun(run.request.conversationIds, callerSessionId), () => launchInScope(run))
  }
  const launchInScope = (run: ReservedRun): Promise<void> => {
    const tracked: Promise<void> = ensureRuntimeDirsOnce()
      .then(() => runner.launch(run))
      .then((result) => {
        // opencode-omo-plugin: queued follow-up은 방금 끝난 run의 부모 세션을 후보로만 받는다. 그 세션이 follow-up의 대화가
        // 아니면 부모 사실이 없다.
        if (result.launch !== undefined) void launch(result.launch, currentLaunchScope()?.sessionId)
      })
      .catch((error: unknown) => {
        deps.logger?.warn("memory reflection launch failed", { error: describe(error) })
      })
      .finally(() => inFlight.delete(tracked))
    inFlight.add(tracked)
    return tracked
  }

  let reconciliation: { readonly promise: Promise<void>; readonly signal: AbortSignal | undefined } | undefined
  // Taken before a pass that then left nothing to reconcile and no reservation held. A reservation write
  // replaces active.lock or pending.json, and adding or removing a run directory changes runs/, so an equal
  // stamp means no state a new pass would act on has changed (#12355). The reflection directory's own mtime
  // is not used: the scheduler lock is created and removed there by every pass.
  let settledRunsStamp: string | undefined
  const reflectionDir = identity.identityPaths.reflection
  const runsDir = join(reflectionDir, "runs")
  const reservationPaths = [join(reflectionDir, "active.lock"), join(reflectionDir, "pending.json")]
  const runsStamp = async (): Promise<string> =>
    (await Promise.all([runsDir, ...reservationPaths].map(modifiedAt))).join(":")
  const startReconciliation = (
    signal: AbortSignal | undefined,
    onContention: MemoryReconcileOptions["onContention"],
    callerLaunch: (run: ReservedRun) => Promise<void>,
  ): Promise<void> => {
    let pendingWork: number | undefined
    return runsStamp().then(async (stamp) => {
      settledRunsStamp = undefined
      await reconcileReflectionRuns({
        identity: asMemoryIdentity(identity),
        reservation: store,
        launch: callerLaunch,
        deferOnSchedulerContention: onContention !== "wait",
        // A kept completion temporary is cleanup a later pass owes once it ages, and nothing it waits for touches
        // runs/ or the reservation files, so it keeps the latch off like an unsettled run does.
        onPassComplete: (state) => {
          pendingWork = state.unsettledRuns + state.keptCompletionTemporaries
        },
        ...(signal === undefined ? {} : { signal }),
      })
      const reserved = (await Promise.all(reservationPaths.map(modifiedAt))).some((mtime) => mtime !== -1)
      if (pendingWork === 0 && !reserved) settledRunsStamp = stamp
    })
  }
  const runtime: MemoryIdentityRuntime = {
    identity,
    store,
    reservationPort: store,
    runner,
    launch,
    async settled(): Promise<void> {
      while (inFlight.size > 0) await Promise.all([...inFlight])
    },
    async reconcile(signal?: AbortSignal, options: MemoryReconcileOptions = {}): Promise<void> {
      const callerLaunch = (run: ReservedRun) => launch(run, options.callerSessionId)
      // The per-turn pass never waits on a run's deadline, so it does not join or start the shared flight.
      if (options.waitPolicy === "none") {
        await reconcileReflectionRuns({
          identity: asMemoryIdentity(identity),
          reservation: store,
          launch: callerLaunch,
          deferOnSchedulerContention: true,
          waitPolicy: "none",
          ...(signal === undefined ? {} : { signal }),
        })
        return
      }
      if (options.skipUnchanged === true && settledRunsStamp !== undefined && (await runsStamp()) === settledRunsStamp)
        return
      // One identity-wide pass, including any already-admitted durable transition. Its first
      // observer owns cancellation; an independent caller retries a foreign abort once, and that
      // retry always runs under the joiner's OWN signal (#11277): it waits for any flight a third
      // caller opened meanwhile, then takes the shared slot itself, so a third caller's abort can
      // never fail it. Never clear the flight on timeout alone: a committed transition may still
      // be finishing. The caller that opens a flight decides how it meets a held scheduler lock; a joiner shares it.
      const startFlight = (owner: AbortSignal | undefined) => {
        const flight: { signal: AbortSignal | undefined; promise: Promise<void> } = {
          signal: owner,
          promise: Promise.resolve(),
        }
        flight.promise = startReconciliation(owner, options.onContention, callerLaunch).finally(() => {
          if (reconciliation === flight) reconciliation = undefined
        })
        return flight
      }
      for (let attempt = 0; ; attempt += 1) {
        signal?.throwIfAborted()
        if (attempt > 0) {
          while (reconciliation !== undefined) await reconciliation.promise.catch(() => {})
        }
        signal?.throwIfAborted()
        const flight = attempt === 0 ? (reconciliation ??= startFlight(signal)) : (reconciliation = startFlight(signal))
        try {
          await flight.promise
        } catch (error) {
          if (signal !== flight.signal) signal?.throwIfAborted()
          if (attempt !== 0 || flight.signal === signal || !flight.signal?.aborted || error !== flight.signal.reason)
            throw error
          continue
        }
        signal?.throwIfAborted()
        return
      }
    },
  }
  return runtime
}



/**
 * opencode가 자식 `opencode run --standalone`에서 쓰는 디렉터리이다(XDG 데이터·상태·캐시의 `opencode`, `OPENCODE_DB`의 디렉터리).
 * omo가 sandbox에 쓰기를 허용하는 senpi agent 디렉터리와 같은 자리이다. 리드 측정: 이 셋에 쓰기를 주면 bwrap 안에서 실행이 끝난다.
 */
export function opencodeStateDirs(env: NodeJS.ProcessEnv): string[] {
  const home = userHomeDir()
  const base = (name: string, fallback: string) => join(env[name] !== undefined && env[name] !== "" ? env[name] : join(home, fallback), "opencode")
  const db = env.OPENCODE_DB
  return [
    base("XDG_DATA_HOME", ".local/share"),
    base("XDG_STATE_HOME", ".local/state"),
    base("XDG_CACHE_HOME", ".cache"),
    ...(db === undefined || db === "" ? [] : [dirname(db)]),
  ]
}

async function modifiedAt(path: string): Promise<number> {
  try {
    return (await stat(path)).mtimeMs
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return -1
    throw error
  }
}

function sameConversations(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id))
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
