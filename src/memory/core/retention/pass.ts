// senpi `memory-core/src/retention/pass.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 플러그인 내부의 memory-core 모듈을 사용한다.
// 보존 패스는 항목 사이에서 취소와 시간 예산을 검사한다. 중단하면 다음 패스에 쓸 커서를 저장한다.
// 크기 한도 패스는 별도 커서를 쓴다. 이 커서는 보존 패스의 순서를 바꾸지 않는다.
import { PassBudget, type RetentionCursor } from "./budget"
import { runRuntimeSizeCap, type RuntimeCapCursor, type RuntimeSizeCapReport } from "./cap"
import { pruneCompletions } from "./completions"
import { LazyRetentionGuard } from "./guard"
import { pruneTranscriptJournals } from "./journals"
import { pruneLegacyRecallRuns, pruneLegacyReflectionSessions, type LegacyRecallRunsOutcome } from "./legacy"
import { appendRetentionLog } from "./log"
import { DAY_MS, describeError, type RetentionContext, type RetentionStoreResult } from "./policy"
import { pruneRecallLedgers } from "./recall-ledgers"
import { pruneReflectionRuns } from "./reflection-runs"
import { readUnreflectedRetentionGate, type UnreflectedRetentionGate } from "./reflection-health-signal"
import { pruneKibitzerSidecars } from "./sidecars"
import { clearRetentionCursor, readRetentionResumePoints, writeRetentionResumePoints } from "./stamp"

export interface RuntimeRetentionOptions extends Omit<RetentionContext, "budget"> {
  readonly ownedSidecars?: ReadonlySet<string>
  readonly maxBytes?: number
  readonly journalFloorMs?: number
}

export interface RuntimeRetentionReport {
  readonly highWater?: number
  readonly skipped: readonly string[]
  readonly runs: RetentionStoreResult
  readonly completions: RetentionStoreResult
  readonly reflectionSessions: RetentionStoreResult
  readonly journals: RetentionStoreResult
  readonly sidecars: RetentionStoreResult
  readonly ledgers: RetentionStoreResult
  readonly recallRuns: LegacyRecallRunsOutcome
  readonly unreflectedGate?: UnreflectedRetentionGate
  readonly cursor?: RetentionCursor | RuntimeCapCursor
  readonly cap?: RuntimeSizeCapReport
}

const EMPTY: RetentionStoreResult = { removed: [], kept: {} }

export async function runRuntimeRetention(options: RuntimeRetentionOptions): Promise<RuntimeRetentionReport> {
  options.signal?.throwIfAborted()
  const stored = await readRetentionResumePoints(options.paths.runtime)
  const budget = new PassBudget(options.now, options.policy.passBudgetMs, options.signal, stored.cursor)
  const context: RetentionContext = { ...options, budget }
  const guard = new LazyRetentionGuard(context)
  const runs = await pruneReflectionRuns(context, guard)
  const completions = await pruneCompletions(context, guard)
  const reflectionSessions = await pruneLegacyReflectionSessions(context, guard)
  const unreflectedGate = options.policy.discardUnreflectedJournals
    ? await readUnreflectedRetentionGate(options.paths.reflection, options.reflectionEnabled ?? true, () =>
        budget.proceed("journals"),
      )
    : undefined
  const journals = await pruneTranscriptJournals(context, guard, unreflectedGate)
  const sidecarResult = await pruneKibitzerSidecars({
    recallDir: options.paths.recall,
    locksDir: options.paths.locks,
    now: options.now,
    maxAgeMs: options.policy.retentionDays * DAY_MS,
    skip: (name) => budget.skip("sidecars", name),
    admit: () => budget.admit("sidecars"),
    done: (name) => budget.done("sidecars", name),
    ...(options.ownedSidecars === undefined ? {} : { owned: options.ownedSidecars }),
    ...(options.warn === undefined ? {} : { warn: options.warn }),
    ...(options.beforeClaimRename === undefined ? {} : { beforeClaimRename: options.beforeClaimRename }),
    ...(options.beforeTombstoneDelete === undefined ? {} : { beforeTombstoneDelete: options.beforeTombstoneDelete }),
  })
  const ledgers = await pruneRecallLedgers(context)
  const recallRuns = await pruneLegacyRecallRuns(context)
  let capResume = options.maxBytes === undefined ? undefined : stored.cap
  let cap: RuntimeSizeCapReport | undefined
  if (options.maxBytes !== undefined && budget.stopped === undefined) {
    cap = await runRuntimeSizeCap({
      ...options,
      maxBytes: options.maxBytes,
      budgetMs: budget.remainingMs(),
      measureSignal:
        options.signal === undefined
          ? AbortSignal.timeout(budget.remainingMs())
          : AbortSignal.any([options.signal, AbortSignal.timeout(budget.remainingMs())]),
      ...(capResume === undefined ? {} : { resume: capResume }),
    })
    capResume = cap.cursor
  }
  await logRemovals(options, {
    runs,
    completions,
    reflectionSessions,
    journals,
    sidecars: sidecarResult.pruned,
    ledgers,
    recallRuns,
    cap,
  })
  const capStalled = cap?.skipped.includes("measure-over-budget") === true
  if (budget.stopped !== undefined || capResume !== undefined) {
    await writeRetentionResumePoints(options.paths.runtime, {
      ...(budget.stopped === undefined ? {} : { cursor: budget.stopped }),
      ...(capResume === undefined ? {} : { cap: capResume, ...(capStalled ? { capStalled: true as const } : {}) }),
    })
    if (budget.aborted) options.signal?.throwIfAborted()
  } else if (stored.cursor !== undefined || stored.cap !== undefined) {
    await clearRetentionCursor(options.paths.runtime)
  }
  const cursor = budget.stopped ?? cap?.cursor
  return {
    ...(guard.value === undefined ? {} : { highWater: guard.value.highWater }),
    skipped: guard.busy ? ["reflection-scheduler-busy"] : [],
    runs,
    completions,
    reflectionSessions,
    journals,
    sidecars: { removed: [...sidecarResult.pruned].sort(), kept: sidecarResult.keptReasons },
    ledgers,
    recallRuns,
    ...(unreflectedGate === undefined ? {} : { unreflectedGate }),
    ...(cursor === undefined ? {} : { cursor }),
    ...(cap === undefined ? {} : { cap }),
  }
}

async function logRemovals(
  options: RuntimeRetentionOptions,
  stores: {
    readonly runs: RetentionStoreResult
    readonly completions: RetentionStoreResult
    readonly reflectionSessions: RetentionStoreResult
    readonly journals: RetentionStoreResult
    readonly sidecars: readonly string[]
    readonly ledgers: RetentionStoreResult
    readonly recallRuns: LegacyRecallRunsOutcome
    readonly cap: RuntimeSizeCapReport | undefined
  },
): Promise<void> {
  const removed: Record<string, string[]> = {
    runs: [...stores.runs.removed],
    completions: [...stores.completions.removed],
    reflectionSessions: [...stores.reflectionSessions.removed],
    journals: [...stores.journals.removed],
    sidecars: [...stores.sidecars].sort(),
    ledgers: [...stores.ledgers.removed],
    ...(stores.recallRuns === "removed" ? { legacy: ["recall/runs"] } : {}),
  }
  for (const eviction of stores.cap?.evicted ?? []) (removed[`cap:${eviction.tier}`] ??= []).push(eviction.name)
  const capEvictedBytes = stores.cap?.evicted.reduce((total, entry) => total + entry.bytes, 0)
  try {
    await appendRetentionLog(options.paths.runtime, {
      at: options.now(),
      removed,
      ...(capEvictedBytes === undefined ? {} : { capEvictedBytes }),
    })
  } catch (error) {
    options.warn?.("memory runtime retention could not write its removal log", { error: describeError(error) })
  }
}

export function summarizeRuntimeRetention(report: RuntimeRetentionReport): {
  readonly removed: number
  readonly [store: string]: number | string | readonly string[]
} {
  const stores = [
    report.runs,
    report.completions,
    report.reflectionSessions,
    report.journals,
    report.sidecars,
    report.ledgers,
  ]
  return {
    removed:
      stores.reduce((total, store) => total + store.removed.length, 0) +
      (report.recallRuns === "removed" ? 1 : 0) +
      (report.cap?.evicted.length ?? 0),
    runs: report.runs.removed.length,
    completions: report.completions.removed.length,
    reflectionSessions: report.reflectionSessions.removed.length,
    journals: report.journals.removed.length,
    sidecars: report.sidecars.removed.length,
    ledgers: report.ledgers.removed.length,
    recallRuns: report.recallRuns,
    skipped: report.skipped,
    ...(report.cursor === undefined ? {} : { interruptedAt: report.cursor.store }),
    ...(report.cap === undefined
      ? {}
      : {
          capBytes: report.cap.maxBytes,
          bytesBefore: report.cap.beforeBytes,
          bytesAfter: report.cap.afterBytes,
          evicted: report.cap.evicted.length,
          evictedBytes: report.cap.evicted.reduce((total, entry) => total + entry.bytes, 0),
          overCapBytes: report.cap.exceededBytes,
          capKeptHighWater: Object.entries(report.cap.kept)
            .filter(([, reason]) => reason === "high-water")
            .map(([name]) => name),
        }),
  }
}
