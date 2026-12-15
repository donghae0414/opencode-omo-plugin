import type { MemoryIdentity } from "../core/identity/resolve"
import type { ReflectionOutcome, ReservedRun } from "../core/reflection/machine"
import type { ReflectionParkTransition } from "../core/reflection/park-file"
import type { ReflectionCompletionOptions, ReflectionReservationLockOptions } from "../core/reflection/reservation"
import type { ReflectionTranscriptState } from "../core/journal/cursor"
import type { SenpiModelPort, SenpiModelRegistryPort } from "./category/types"

import type { MemoryConfigResult } from "./config"
import type { ComponentLogger } from "../component-logger"
import type { ReflectionCompletionRecord, ReflectionLiveSession } from "./completion"
import type { ResolveAndPreflightMemoryLaunch } from "./memory-launch-preflight"
import type { ReflectionSessionModel, ReflectionThinkingLevel } from "./resolve-model"
import type { ReflectionSandbox } from "./spawn"

export interface ReflectionReservationPort {
  readState(options?: ReflectionReservationLockOptions): Promise<{ readonly active?: ReservedRun }>
  complete(
    runId: string,
    outcome: ReflectionOutcome,
    options?: ReflectionCompletionOptions,
  ): Promise<{
    readonly outcome: ReflectionOutcome
    readonly launch?: ReservedRun
    readonly park?: ReflectionParkTransition
  }>
}

export interface ReflectionRunSettledResult {
  readonly runId: string
  readonly outcome: ReflectionOutcome
  readonly reason?: string
  readonly detail?: string
  readonly completion: ReflectionCompletionRecord
  readonly launch?: ReservedRun
  readonly park?: ReflectionParkTransition
  readonly integrationPending?: undefined
}

/** A dirty parent deferred the integration: the run keeps its reservation and records no completion yet. */
export interface ReflectionRunIntegrationPendingResult {
  readonly runId: string
  readonly outcome: "parent_dirty"
  readonly integrationPending: true
  readonly detail?: string
  /** The one parent_dirty notice, present only on the run's first deferral. */
  readonly notice?: ReflectionCompletionRecord
  readonly reason?: undefined
  readonly completion?: undefined
  readonly launch?: undefined
  readonly park?: undefined
}

export type ReflectionRunResult = ReflectionRunSettledResult | ReflectionRunIntegrationPendingResult

export interface ReflectionRunner {
  launch(request: ReservedRun): Promise<ReflectionRunResult>
}

export interface SenpiSubprocessRunnerOptions {
  readonly identity: MemoryIdentity
  readonly memoryRoot?: string
  readonly reservation: ReflectionReservationPort
  readonly logger?: ComponentLogger
  readonly resolveModelRegistry: () => Promise<SenpiModelRegistryPort<SenpiModelPort> | undefined>
  readonly resolveSessionModel?: () => Promise<ReflectionSessionModel | undefined>
  readonly resolveParentContextTokens?: () => Promise<number | undefined>
  readonly resolveParentSessionId?: () => Promise<string | undefined>
  readonly resolveParentCacheReusable?: () => Promise<boolean>
  readonly loadConfig: (options?: { readonly cwd?: string }) => MemoryConfigResult
  /** opencode-omo-plugin: quick 자식과 모델 목록 검사에서 끌 다른 플러그인 id이다(senpi `--no-extensions`). */
  readonly resolveOtherPlugins?: () => Promise<readonly string[]>
  readonly cwd?: string
  readonly env?: NodeJS.ProcessEnv
  readonly deadlineMs?: number
  readonly terminationGraceMs?: number
  readonly maxOutputBytes?: number
  readonly sandbox?: ReflectionSandbox
  readonly liveSession?: () => ReflectionLiveSession | undefined
  readonly getTranscriptState?: (conversationId: string) => Promise<ReflectionTranscriptState>
  readonly now?: () => Date
  readonly opencodeCommand?: string
  readonly opencodePrefixArgs?: readonly string[]
  readonly resolveAndPreflightLaunch?: ResolveAndPreflightMemoryLaunch
  readonly supervisorPath?: string
  readonly withWriterLock?: <T>(operation: () => Promise<T>) => Promise<T>
}

export type ExecutionResult = {
  readonly outcome: ReflectionOutcome
  readonly reason?: string
  readonly detail?: string
  readonly model?: string
  readonly thinking?: ReflectionThinkingLevel
}
