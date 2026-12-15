// senpi `memory-core/src/retention/policy.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 플러그인 내부의 memory-core 모듈을 사용한다.
import { join } from "node:path"

import { lstat, readdir } from "../fs/resilient"
import type { MemoryIdentityPaths } from "../identity/layout"
import type { PassBudget } from "./budget"

export const DAY_MS = 24 * 60 * 60 * 1000

export interface RuntimeRetentionPolicy {
  readonly retentionDays: number
  readonly abandonedJournalDays: number
  readonly discardUnreflectedJournals: boolean
  readonly completionsDays: number
  readonly passBudgetMs: number
}

export const DEFAULT_RUNTIME_RETENTION: RuntimeRetentionPolicy = {
  retentionDays: 7,
  abandonedJournalDays: 14,
  discardUnreflectedJournals: false,
  completionsDays: 30,
  passBudgetMs: 60_000,
}

export type RetentionKeepReason =
  | "anchor"
  | "locked"
  | "live"
  | "malformed"
  | "newest"
  | "no-mark"
  | "no-terminal"
  | "owned"
  | "pending-compaction"
  | "pending-delivery"
  | "pruned"
  | "recent"
  | "reserved"
  | "run-present"
  | "state-unreadable"
  | "unfolded-terminal"
  | "unclassified"
  | "scheduler-busy"
  | "claim-failed"
  | "reflection-unhealthy"
  | "unreflected-retention-off"
  | "changed-during-removal"
  | "state-behind-transcript"

export interface RetentionStoreResult {
  readonly removed: readonly string[]
  readonly kept: Readonly<Record<string, RetentionKeepReason>>
}

export interface RetentionContext {
  readonly paths: MemoryIdentityPaths
  readonly policy: RuntimeRetentionPolicy
  readonly now: () => number
  readonly isLiveSession?: (sessionId: string) => boolean
  readonly reflectionEnabled?: boolean
  readonly signal?: AbortSignal
  readonly warn?: (message: string, fields: Readonly<Record<string, unknown>>) => void
  readonly beforeClaimRename?: (from: string, to: string) => Promise<void>
  readonly budget?: PassBudget
  readonly beforeJournalClaim?: (sessionId: string) => Promise<void>
  readonly beforeTombstoneDelete?: (tombstone: string) => Promise<void>
}

export class StoreTally {
  readonly removed: string[] = []
  readonly kept: Record<string, RetentionKeepReason> = {}

  keep(name: string, reason: RetentionKeepReason): void {
    this.kept[name] = reason
  }

  result(): RetentionStoreResult {
    return { removed: [...this.removed].sort(), kept: { ...this.kept } }
  }
}

export function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function listNames(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory)).sort()
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return []
    throw error
  }
}

export async function newestMtime(path: string): Promise<number | undefined> {
  const stats = await lstat(path).catch(() => undefined)
  if (stats === undefined) return undefined
  let newest = stats.mtimeMs
  if (!stats.isDirectory()) return newest
  for (const name of await listNames(path)) {
    const inner = await newestMtime(join(path, name))
    if (inner !== undefined && inner > newest) newest = inner
  }
  return newest
}

export async function idleSince(path: string, cutoffMs: number): Promise<boolean> {
  const newest = await newestMtime(path)
  return newest !== undefined && newest <= cutoffMs
}
