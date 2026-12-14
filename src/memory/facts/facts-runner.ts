// senpi omo-senpi `components/memory/facts-runner.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 설정과 모델 해석·실행·취소는 주입 포트로 받는다. 모델 대체 후보는 없다.
// - 사람 라우팅은 후속 작업이다. 사람 목록과 별칭은 비어 있다.
// - senpi 세션 가드가 없으므로 단일 초과 항목 예외 없이 기존 초과 실패 경로를 쓴다.
// - 페이로드 준비를 분리한다. 준비가 실패하면 큐 소유권을 반납한다.
// - memory-core의 실제 모듈에서 가져온다.
import { randomUUID } from "node:crypto"
import { basename, join } from "node:path"

import { FactsFailureStore } from "../core/facts/failures-store"
import { FactsQueue } from "../core/facts/queue"
import { selectLaunchable } from "../core/facts/failures-selection"
import type { FactsFailureReason } from "../core/facts/failures-schema"
import { hasFailureReader, readLaunchableFailures, type FactsFailureReadPort } from "./facts-launch-selection"
import { queueEntryTargets, type FactsFailurePort } from "./facts-failure-recording"
import { prepareFactsBatch } from "./facts-batch-selection"
import { drainFactsLaunches } from "./facts-drain"
import { FactsTerminalWrites } from "./facts-terminal-writes"
import { launchFactsRun } from "./facts-launch"
import { readRunJson } from "../worker/run-artifacts"

export type { FactsExtractorRunnerOptions, FactsLaunchInput, FactsLaunchOutcome, FactsLaunchResult, FactsModelResolution, FactsSettings } from "./facts-runner-types"
import type {
  FactsExtractorRunnerOptions,
  FactsLaunchResult,
  FactsRunLedger,
} from "./facts-runner-types"
import { describe, FACTS_DEADLINE_MS, reserveFactsRunDir } from "./facts-run-storage"
import { createFactsRunMaintenance } from "./facts-run-maintenance"

export class FactsExtractorRunner {
  private readonly queue: FactsQueue
  private readonly now: () => Date
  private readonly terminal: FactsTerminalWrites
  private readonly failureReader: FactsFailureReadPort
  private readonly maintenance: ReturnType<typeof createFactsRunMaintenance>
  private activeLaunch: Promise<FactsLaunchResult> | undefined
  private activeAbort: AbortController | undefined
  private readonly activeReconciles = new Map<Promise<FactsLaunchResult>, AbortController>()

  constructor(private readonly options: FactsExtractorRunnerOptions) {
    this.queue = options.queue ?? new FactsQueue({ identityPaths: options.identity.paths })
    this.now = options.now ?? (() => new Date())
    const store = new FactsFailureStore({ identityPaths: options.identity.paths, now: this.now })
    const failures: FactsFailurePort = options.failures ?? store
    // A recording double that cannot read falls back to the durable store: gating must never
    // be answered by a seam that does not know the real ledger.
    this.failureReader = hasFailureReader(failures) ? failures : store
    this.terminal = new FactsTerminalWrites({
      failures,
      now: this.now,
      markConsumed: (entries) => this.queue.markConsumed(entries),
      receiptsDir: options.identity.paths.runtime,
      ...(options.writeTerminalSentinel === undefined ? {} : { write: options.writeTerminalSentinel }),
      ...(options.removeRunArtifact === undefined ? {} : { remove: options.removeRunArtifact }),
      ...(options.logger === undefined ? {} : { warn: (message, fields) => options.logger?.warn(message, fields) }),
    })
    this.maintenance = createFactsRunMaintenance(options, this.terminal, this.now)
  }

  async launchPending(signal?: AbortSignal): Promise<FactsLaunchResult> {
    if (signal?.aborted === true) return { status: "skipped" }
    if (this.activeLaunch !== undefined) return { status: "active" }
    const abort = new AbortController()
    this.activeAbort = abort
    const launchSignal = signal === undefined ? abort.signal : AbortSignal.any([signal, abort.signal])
    const operation = drainFactsLaunches(() => this.launchPendingOnce(launchSignal), launchSignal)
    this.activeLaunch = operation
    try {
      return await operation
    } finally {
      if (this.activeLaunch === operation) {
        this.activeLaunch = undefined
        this.activeAbort = undefined
      }
    }
  }

  /**
   * Stops the in-flight child AND every reconcile still in flight, then waits for them. A
   * reconcile is detached at bind (`fire("reconcile")`), so without this a shutdown could release
   * the identity while the reconcile's remaining steps still write into its runtime tree - for a
   * transient run (#7765) that recreates the directories finalize has just removed.
   */
  async cancelActive(): Promise<void> {
    for (const abort of this.activeReconciles.values()) abort.abort()
    this.activeAbort?.abort()
    await Promise.allSettled([...this.activeReconciles.keys(), this.activeLaunch])
  }

  async reconcilePending(signal?: AbortSignal): Promise<FactsLaunchResult> {
    const abort = new AbortController()
    const operation = this.reconcilePendingOnce(
      signal === undefined ? abort.signal : AbortSignal.any([signal, abort.signal]),
    )
    this.activeReconciles.set(operation, abort)
    try {
      return await operation
    } finally {
      this.activeReconciles.delete(operation)
    }
  }

  private async reconcilePendingOnce(signal: AbortSignal): Promise<FactsLaunchResult> {
    const active = await this.maintenance.reconcile()
    if (active) return { status: "active" }
    if (signal.aborted) return { status: "skipped" }
    return { status: "empty" }
  }

  private async launchPendingOnce(signal: AbortSignal): Promise<FactsLaunchResult> {
    const isAborted = (): boolean => signal.aborted
    if (isAborted()) return { status: "skipped" }
    if (await this.maintenance.reconcile()) return { status: "active" }
    const pending = await this.queue.listPending()
    if (isAborted()) return { status: "skipped" }
    if (pending.length === 0) return { status: "empty" }
    const ledger = await readLaunchableFailures(this.failureReader, (message, fields) =>
      this.options.logger?.warn(message, fields),
    )
    if (!ledger.ok || isAborted()) return { status: "skipped" }
    const selection = selectLaunchable(pending, ledger.failures, this.now())
    if (selection.selected.length === 0) return { status: "empty" }
    const claimId = randomUUID()
    const entries = await this.queue.claim(selection.selected, claimId)
    if (entries.length === 0) return { status: "active" }
    const releaseClaim = async (): Promise<void> => this.queue.releaseClaim(entries, claimId)
    const deadlineMs = this.options.deadlineMs ?? FACTS_DEADLINE_MS
    let resolution: Awaited<ReturnType<FactsExtractorRunnerOptions["resolveModel"]>>
    try {
      resolution = await this.options.resolveModel()
    } catch (error) {
      await releaseClaim()
      throw error
    }
    if (resolution.kind === "unavailable") {
      this.options.logger?.warn("facts extraction skipped: no usable user-selected model", { cause: resolution.cause })
      await releaseClaim()
      return { status: "skipped" }
    }

    let prepared: Awaited<ReturnType<typeof prepareFactsBatch>>
    try {
      prepared = await prepareFactsBatch({ ...this.options, entries, now: this.now, terminal: this.terminal })
    } catch (error) {
      await releaseClaim()
      throw error
    }
    if (prepared.status !== "prepared") {
      await releaseClaim()
      return prepared
    }
    const { repo, payload } = prepared
    const batch = payload.entries
    await this.queue.releaseClaim(
      entries.filter((entry) => !batch.includes(entry)),
      claimId,
    )
    const batchId = (this.options.createBatchId ?? randomUUID)()
    const launchedAt = this.now().getTime()
    if (isAborted()) {
      await this.queue.releaseClaim(batch, claimId)
      return { status: "skipped" }
    }
    let runDir: string | undefined
    try {
      runDir = await reserveFactsRunDir({
        factsDir: this.options.identity.paths.facts,
        locksDir: this.options.identity.paths.locks,
        entries: batch,
        batchId,
        launchedAt,
        deadlineMs,
        terminationGraceMs: this.options.terminationGraceMs,
        receiptsDir: this.options.identity.paths.runtime,
        warn: (message, fields) => this.options.logger?.warn(message, fields),
      })
    } catch (error) {
      await this.queue.releaseClaim(batch, claimId)
      throw error
    }
    if (runDir === undefined) {
      await this.queue.releaseClaim(batch, claimId)
      return { status: "active" }
    }
    const runId = basename(runDir)
    if (isAborted()) {
      await this.queue.releaseClaim(batch, claimId)
      return { status: "skipped" }
    }
    try {
      const cancelled = await launchFactsRun({
        runId,
        runDir,
        payload,
        model: resolution.model,
        ...(resolution.thinking === undefined ? {} : { thinking: resolution.thinking }),
        deadlineMs,
        signal,
        launch: this.options.launch,
      })
      if (cancelled) {
        try {
          return await this.abandonCancelledRun(runDir, runId)
        } finally {
          await this.queue.releaseClaim(batch, claimId)
        }
      }
    } catch (error) {
      const reason: FactsFailureReason = "child_exit"
      try {
        await this.terminal.fail({
          runDir,
          runId,
          batchId,
          targets: queueEntryTargets(batch),
          reason,
          detail: describe(error),
        })
      } finally {
        await this.queue.releaseClaim(batch, claimId)
      }
      return { status: "failed", runId }
    } finally {
      if (isAborted()) await this.queue.releaseClaim(batch, claimId)
    }
    try {
      return await this.maintenance.finalize(runDir, repo)
    } finally {
      await this.queue.releaseClaim(batch, claimId)
    }
  }

  private async abandonCancelledRun(runDir: string, runId: string): Promise<FactsLaunchResult> {
    const ledger = await readRunJson<FactsRunLedger>(join(runDir, "ledger.json"))
    await this.terminal.abandon(runDir, ledger, "session_shutdown")
    return { status: "failed", runId }
  }
}
