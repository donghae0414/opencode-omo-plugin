// senpi omo-senpi `components/memory/facts-batch-apply.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 플러그인에는 새 온보딩 적용 항목을 만드는 경로가 없다. 적용과 기존 항목 복구만 남긴다.
// - 메모리 변경 계획을 sidecar 없이 가져온다.
// - 사람 라우팅은 omo 원본 2253abb938 `facts-batch-apply.ts:140-148`(`resolveFactsPeopleRouting`)처럼 identity별 설정에서 푼다.
//   omo 설정 대신 이 플러그인의 `MemorySettings`를 읽는다.
// - memory-core 의존성이 있는 경우 실제 모듈에서 가져온다.
import { join } from "node:path"

import type { GitMemoryRepo } from "../core/git/repo"
import { LockContentionError } from "../core/locks/acquire-core"
import { applyFactsRecovery, findFactsBatchReceipt } from "../core/facts/recovery"
import { createLockRecord } from "../core/locks/lock-record"
import { isUnappliedStaleFactsRecovery } from "../core/facts/recovery-ownership"
import { memoryWriterLockPath } from "../core/locks/domains"
import { validateFactsRecovery, type FactsExtractionRecord, type parseFactsExtractionJsonl } from "../core/facts/extraction"
import { withLock } from "../core/locks/acquire"
import type { AgreementEvent } from "../core/agreements/mutate"
import { FactsPlanParentDirtyError, planFactsMutation, type FactsApplyRecovery } from "../core/facts/mutation-plan"
import type { AgreementExtractionRecord, AgreementsPolicy } from "../core/agreements/types"
import type { FactsPeopleRouting } from "../core/facts/person-routing"
import type { MemorySettings } from "../../options.ts"

import type { FactsIdentity, FactsLogger } from "./facts-runner-types"
import type { FactsRunLedger } from "./facts-runner-types"
import { updateRunLedger } from "../worker/run-artifacts"

const WRITER_ATTEMPTS = 3

export type Applied =
  | { readonly outcome: "committed"; readonly sha: string; readonly affectedPaths: readonly string[] }
  | { readonly outcome: "parent_dirty"; readonly detail?: string }
  | { readonly outcome: "unchanged" }

/** The cross-process `memory-write` lock every facts apply takes (2 s wait per attempt). */
export async function withFactsWriterLock<T>(
  locksDir: string,
  operation: () => Promise<T>,
  attempt: number,
  runId = `facts-${attempt}`,
): Promise<T> {
  const record = await createLockRecord("memory-write", { runId })
  return withLock(memoryWriterLockPath(locksDir), record, operation, { waitTimeoutMs: 2_000 })
}

/** What an applied batch's envelope keeps so a later process can finish it (`request.json`). */
export interface AppliedFactsRequest {
  readonly records: readonly FactsExtractionRecord[]
  readonly people: FactsPeopleRouting
}

export function appliedFactsDir(factsDir: string): string {
  return join(factsDir, "applied")
}

export function resolveFactsPeopleRouting(settings: Pick<MemorySettings, "people" | "agents">, identity: string): FactsPeopleRouting {
  const override = settings.agents[identity]?.people
  return {
    enabled: override?.enabled ?? settings.people.enabled,
    maxEntries: override?.max_entries ?? settings.people.max_entries,
    maxEntryChars: override?.max_entry_chars ?? settings.people.max_entry_chars,
  }
}

type ClaimedApplyOptions = {
  readonly runDir: string
  readonly ledger: FactsRunLedger
  readonly repo: GitMemoryRepo
  readonly records: ReturnType<typeof parseFactsExtractionJsonl>
  readonly agreements?: readonly AgreementExtractionRecord[]
  readonly agreementsPolicy?: AgreementsPolicy
  readonly people: FactsPeopleRouting
  readonly identity: FactsIdentity
  readonly logger?: FactsLogger
}

export async function applyFactsWithRetries(
  options: ClaimedApplyOptions & {
    readonly withWriterLock: <T>(operation: () => Promise<T>, attempt: number) => Promise<T>
    readonly retryDelay?: (attempt: number, delayMs: number) => Promise<void>
    readonly random?: () => number
  },
): Promise<Applied | undefined> {
  for (let attempt = 1; attempt <= WRITER_ATTEMPTS; attempt += 1) {
    try {
      return await options.withWriterLock(async () => applyClaimed(options), attempt)
    } catch (error) {
      if (!(error instanceof LockContentionError)) throw error
      if (attempt === WRITER_ATTEMPTS) {
        options.logger?.warn("facts extractor memory-write lock exhausted", { runId: options.ledger.runId })
        return undefined
      }
      const jitter = 25 + Math.floor((options.random ?? Math.random)() * 76)
      await (options.retryDelay ?? delay)(attempt, jitter)
    }
  }
  return undefined
}

async function applyClaimed(options: ClaimedApplyOptions): Promise<Applied> {
  const receipt = await findFactsBatchReceipt(options.repo, options.ledger.batchId)
  if (receipt !== undefined)
    return {
      outcome: "committed",
      sha: receipt.sha,
      affectedPaths: await receiptPaths(options.repo, receipt.sha, options.ledger.batchId),
    }
  const agreements = options.agreements ?? []
  const batch = {
    batchId: options.ledger.batchId,
    records: options.records,
    ...(agreements.length === 0 ? {} : { agreements }),
  }
  let recovery: FactsApplyRecovery | undefined = options.ledger.applyRecovery
  if (recovery !== undefined) validateFactsRecovery(recovery, batch)
  // A stored plan from an older HEAD that wrote nothing is re-planned, never left to fail for good (#15417).
  if (recovery === undefined || (await isUnappliedStaleFactsRecovery(options.repo, recovery))) {
    try {
      recovery = await planFactsMutation(
        options.repo,
        batch,
        options.people,
        undefined,
        options.agreementsPolicy,
        (event) => logAgreementEvent(options.logger, options.ledger.batchId, event),
      )
    } catch (error) {
      if (error instanceof FactsPlanParentDirtyError) return { outcome: "parent_dirty", detail: error.message }
      throw error
    }
    if (recovery.paths.length === 0) return { outcome: "unchanged" }
    await updateRunLedger(`${options.runDir}/ledger.json`, {
      headBeforeApply: recovery.headBeforeApply,
      applyRecovery: recovery,
    })
  }
  const result = await applyFactsRecovery(
    options.repo,
    recovery,
    options.records.length + agreements.length,
    {
      agentId: options.identity.id,
      authorName: "Facts Extractor",
    },
    {
      batch,
      agreementsPolicy: options.agreementsPolicy,
      publishRecovery: async (next) => {
        await updateRunLedger(`${options.runDir}/ledger.json`, { applyRecovery: next })
      },
    },
  )
  return result.outcome === "parent_dirty"
    ? result
    : { outcome: "committed", sha: result.sha, affectedPaths: result.affectedPaths }
}

function logAgreementEvent(logger: FactsLogger | undefined, batchId: string, event: AgreementEvent): void {
  switch (event.kind) {
    case "evicted":
      logger?.warn("agreement ledger full: evicted the oldest unreaffirmed agreement", {
        batchId,
        id: event.item.id,
        text: event.item.text,
        since: event.item.since,
        forText: event.forText,
      })
      return
    case "refused":
      logger?.warn("agreement ledger full: refused a new agreement (nothing evictable)", { batchId, text: event.text })
      return
    case "stale-reaffirm":
      logger?.warn("agreement reaffirm ignored: the agreement is no longer in the ledger", { batchId, id: event.id })
      return
  }
}

// A batch answered from its receipt (a retried client batchId) reports the paths that commit wrote.
async function receiptPaths(repo: GitMemoryRepo, sha: string, batchId: string): Promise<readonly string[]> {
  const commits = await repo.log({ includePaths: true, grep: [`Omo-Facts-Batch: ${batchId}`] })
  return commits.find((commit) => commit.sha === sha)?.paths ?? []
}

function delay(_attempt: number, milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}
