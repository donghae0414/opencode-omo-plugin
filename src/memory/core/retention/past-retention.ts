// senpi `memory-core/src/retention/past-retention.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 플러그인 내부의 memory-core 모듈을 사용한다.
import { join } from "node:path"

import { existsSync, lstat } from "../fs/resilient"
import type { MemoryIdentityPaths } from "../identity/layout"
import {
  readReflectionRunIdMark,
  reflectionRunNumber,
  scanReflectionRunHighWater,
} from "../reflection/run-id-high-water"
import { COMPLETIONS_KEEP_NEWEST, readCompletion } from "./completions"
import { classifyJournalEntry } from "./journals"
import { readUnreflectedRetentionGate } from "./reflection-health-signal"
import { DAY_MS, idleSince, listNames, type RuntimeRetentionPolicy } from "./policy"
import { RETENTION_TOMBSTONE_PREFIX, classifyReflectionRun } from "./reflection-runs"
import { KIBITZER_ENCODED_SESSION_PATTERN, kibitzerSidecarsRoot } from "./sidecars"
import { measureTreeBytes } from "./size"

export interface RuntimePastRetention {
  readonly runs: number
  readonly journals: number
  readonly sidecars: number
  readonly unclassifiedJournals: number
}

async function pastRetentionRunNames(input: {
  readonly paths: MemoryIdentityPaths
  readonly policy: RuntimeRetentionPolicy
  readonly now: () => number
}): Promise<string[]> {
  const cutoff = input.now() - input.policy.retentionDays * DAY_MS
  const runsDir = join(input.paths.reflection, "runs")
  const highWater = await scanReflectionRunHighWater(input.paths)
  const folded: { name: string; finishedAt: number }[] = []
  for (const name of await listNames(runsDir)) {
    if (name.startsWith(RETENTION_TOMBSTONE_PREFIX)) continue
    const classified = await classifyReflectionRun(join(runsDir, name), name)
    if (typeof classified !== "string") folded.push({ name, finishedAt: classified.finishedAt })
  }
  const newest = folded.toSorted(
    (left, right) => right.finishedAt - left.finishedAt || right.name.localeCompare(left.name),
  )[0]?.name
  const names: string[] = []
  for (const run of folded) {
    if (run.name === newest || reflectionRunNumber(run.name) === highWater || run.finishedAt > cutoff) continue
    if (await idleSince(join(runsDir, run.name), cutoff)) names.push(run.name)
  }
  return names
}

export async function countRuntimePastRetention(input: {
  readonly paths: MemoryIdentityPaths
  readonly policy: RuntimeRetentionPolicy
  readonly now: () => number
  readonly isLiveSession?: (sessionId: string) => boolean
  readonly reflectionEnabled?: boolean
  readonly signal?: AbortSignal
}): Promise<RuntimePastRetention> {
  const cutoff = input.now() - input.policy.retentionDays * DAY_MS
  const runs = (await pastRetentionRunNames(input)).length

  let journals = 0
  let unclassifiedJournals = 0
  const context = {
    paths: input.paths,
    policy: input.policy,
    now: input.now,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  const gate = await readUnreflectedRetentionGate(input.paths.reflection, input.reflectionEnabled ?? true)
  for (const sessionId of await listNames(input.paths.transcripts)) {
    if (input.isLiveSession?.(sessionId) === true) continue
    const verdict = await classifyJournalEntry(context, join(input.paths.transcripts, sessionId), gate)
    if (verdict === undefined) continue
    if (typeof verdict !== "string") journals += 1
    else if (verdict === "unclassified") unclassifiedJournals += 1
  }

  let sidecars = 0
  const root = kibitzerSidecarsRoot(input.paths.recall)
  for (const name of await listNames(root)) {
    if (!KIBITZER_ENCODED_SESSION_PATTERN.test(name)) continue
    const stats = await lstat(join(root, name)).catch(() => undefined)
    if (stats?.isDirectory() === true && (await idleSince(join(root, name), cutoff))) sidecars += 1
  }
  return { runs, journals, sidecars, unclassifiedJournals }
}

export async function measureUnreflectedJournalBytes(input: {
  readonly paths: MemoryIdentityPaths
  readonly policy: RuntimeRetentionPolicy
  readonly signal?: AbortSignal
}): Promise<number> {
  const context = {
    paths: input.paths,
    now: () => Number.POSITIVE_INFINITY,
    policy: { ...input.policy, retentionDays: 0, abandonedJournalDays: 0, discardUnreflectedJournals: true },
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  }
  let bytes = 0
  for (const sessionId of await listNames(input.paths.transcripts)) {
    const dir = join(input.paths.transcripts, sessionId)
    const verdict = await classifyJournalEntry(context, dir)
    if (verdict === undefined) continue
    if (verdict === "state-behind-transcript") bytes += await measureTreeBytes(dir)
    if (typeof verdict === "string") continue
    if (verdict.kind === "never") bytes += await measureTreeBytes(dir)
    else if (verdict.kind === "partly") bytes += await measureTreeBytes(join(dir, "transcript.jsonl"))
  }
  return bytes
}

export interface RuntimePastRetentionOtherStores {
  readonly completions: number
  readonly ledgers: number
  readonly legacy: number
}

export async function countRuntimePastRetentionOtherStores(input: {
  readonly paths: MemoryIdentityPaths
  readonly policy: RuntimeRetentionPolicy
  readonly now: () => number
  readonly signal?: AbortSignal
}): Promise<RuntimePastRetentionOtherStores> {
  const highWater = await scanReflectionRunHighWater(input.paths)
  const removedRuns = new Set(await pastRetentionRunNames(input))
  const mark = Math.max((await readReflectionRunIdMark(input.paths.reflection)) ?? 0, highWater)
  const completionsCutoff = input.now() - input.policy.completionsDays * DAY_MS
  const retentionCutoff = input.now() - input.policy.retentionDays * DAY_MS

  const dir = join(input.paths.reflection, "completions")
  const records: { readonly runId: string; readonly finishedAt: number; readonly consumed: boolean }[] = []
  for (const name of await listNames(dir)) {
    input.signal?.throwIfAborted()
    if (!name.endsWith(".json")) continue
    const record = await readCompletion(join(dir, name), name.slice(0, -".json".length))
    if (record !== undefined) records.push(record)
  }
  const newest = new Set(
    records
      .toSorted((left, right) => right.finishedAt - left.finishedAt || (left.runId < right.runId ? 1 : -1))
      .slice(0, COMPLETIONS_KEEP_NEWEST)
      .map((record) => record.runId),
  )
  let completions = 0
  for (const record of records) {
    const number = reflectionRunNumber(record.runId)
    if (newest.has(record.runId) || !record.consumed || record.finishedAt > completionsCutoff) continue
    if (!removedRuns.has(record.runId) && existsSync(join(input.paths.reflection, "runs", record.runId))) continue
    if (number === 0 || number > mark || number === highWater) continue
    completions += 1
  }

  let ledgers = 0
  for (const name of await listNames(input.paths.recallLedger)) {
    input.signal?.throwIfAborted()
    if (!name.endsWith(".json")) continue
    const stats = await lstat(join(input.paths.recallLedger, name)).catch(() => undefined)
    if (stats?.isFile() === true && stats.mtimeMs <= completionsCutoff) ledgers += 1
  }

  let legacy = 0
  for (const name of await listNames(input.paths.reflectionSessions)) {
    input.signal?.throwIfAborted()
    if (
      reflectionRunNumber(name) !== highWater &&
      (await idleSince(join(input.paths.reflectionSessions, name), retentionCutoff))
    )
      legacy += 1
  }
  const recallRuns = join(input.paths.recall, "runs")
  if (existsSync(recallRuns) && (await idleSince(recallRuns, retentionCutoff))) legacy += 1
  return { completions, ledgers, legacy }
}
