// senpi omo-senpi `components/memory/facts-runner.ts`(oh-my-openagent ceec5ecc4b)의 페이로드 준비를 옮겼다.
// 바꾼 점:
// - repo와 페이로드 준비를 실행 루프 밖으로 분리한다.
// - 초과 항목은 예외 없이 원래 실패 경로를 쓴다.
// - 사람 목록은 omo 원본 2253abb938 `facts-runner.ts:169-180`처럼 repo에서 읽는다(`facts-people-payload.ts`).
import { join } from "node:path"
import type { FactsPayload } from "../core/facts/extraction"
import { selectCappedFactsBatch } from "../core/facts/payload-cap"
import type { FactsQueueEntry } from "../core/facts/schema"
import { existsSync } from "../core/fs/resilient"
import { GitMemoryRepo } from "../core/git/repo"
import { buildDefaultSeedFiles } from "../core/seeds/seeds"
import { readFactsAgreementsPayload, resolveFactsAgreements } from "./facts-agreements"
import { readFactsPeoplePayload } from "./facts-people-payload"
import { classifyOversizePayload } from "./facts-oversize"
import type { FactsExtractorRunnerOptions } from "./facts-runner-types"
import type { FactsTerminalWrites } from "./facts-terminal-writes"

type PrepareInput = Pick<FactsExtractorRunnerOptions, "identity" | "settings" | "createPreflightId" | "logger"> & {
  readonly entries: readonly FactsQueueEntry[]
  readonly terminal: FactsTerminalWrites
  readonly now: () => Date
}

type PreparedBatch =
  | { readonly status: "skipped" | "empty" }
  | { readonly status: "prepared"; readonly repo: GitMemoryRepo; readonly payload: FactsPayload }

export async function prepareFactsBatch(input: PrepareInput): Promise<PreparedBatch> {
  const { entries } = input
  const repo = new GitMemoryRepo({ dir: input.identity.paths.repo, agentId: input.identity.id })
  if (!existsSync(join(repo.dir, ".git"))) await repo.init({ seedFiles: buildDefaultSeedFiles() })
  const people = await readFactsPeoplePayload(repo.dir)
  const agreements = await readFactsAgreementsPayload(repo.dir, resolveFactsAgreements(input.settings()))
  const envelope = {
    version: 1,
    agreementEventVersion: 1,
    identity: input.identity.id,
    today: input.now().toISOString().slice(0, 10),
    ...people,
    ...agreements,
  } as const
  const capped = selectCappedFactsBatch({ entries, envelope, now: input.now() })
  const envelopeRefused = await classifyOversizePayload({
    terminal: input.terminal,
    envelope,
    oversized: capped.oversized,
    pending: entries,
    envelopeOversized: capped.envelopeOversized,
    ...(input.createPreflightId === undefined ? {} : { createFailureId: input.createPreflightId }),
    warn: (message, fields) => input.logger?.warn(message, fields),
  })
  if (envelopeRefused) return { status: "skipped" }
  if (capped.selected.length === 0) {
    input.logger?.warn("facts batch selection carried nothing within the payload cap", {
      pending: entries.length,
      oversized: capped.oversized.length,
    })
    return { status: "empty" }
  }
  return { status: "prepared", repo, payload: { ...envelope, entries: capped.selected } }
}
