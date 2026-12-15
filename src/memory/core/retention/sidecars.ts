// senpi `memory-core/src/retention/sidecars.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 플러그인 내부의 memory-core 모듈을 사용한다.
import { randomUUID } from "node:crypto"
import { basename, dirname, join } from "node:path"

import { lstat, readdir, rename } from "../fs/resilient"
import { removeTree } from "../fs/remove-tree"
import { LockContentionError, acquireLock, createLockRecord, releaseLock, type LockRecord } from "../locks"
import type { RetentionKeepReason } from "./policy"

export const KIBITZER_SIDECAR_OWNER_LOCK_PURPOSE = "recall-sidecar"
export const KIBITZER_SIDECAR_TOMBSTONE_PREFIX = ".prune-"
export const KIBITZER_ENCODED_SESSION_PATTERN = /^[A-Za-z0-9_-]+$/
const SIDECARS_DIRNAME = "sidecars"
const OWNER_LOCK_PREFIX = "recall-sidecar."
const OWNER_LOCK_SUFFIX = ".lock"

export const KIBITZER_SIDECAR_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

export function kibitzerSidecarsRoot(recallDir: string): string {
  return join(recallDir, SIDECARS_DIRNAME)
}

export function kibitzerSidecarOwnerLockPathFor(locksDir: string, encodedSession: string): string {
  return join(locksDir, `${OWNER_LOCK_PREFIX}${encodedSession}${OWNER_LOCK_SUFFIX}`)
}

export interface PruneKibitzerSidecarsOptions {
  readonly recallDir: string
  readonly locksDir: string
  readonly now?: () => number
  readonly maxAgeMs?: number
  readonly owned?: ReadonlySet<string>
  readonly warn?: (message: string, details: Record<string, unknown>) => void
  readonly beforeClaimRename?: (from: string, to: string) => Promise<void>
  readonly beforeTombstoneDelete?: (tombstone: string) => Promise<void>
  readonly skip?: (name: string) => boolean
  readonly admit?: () => boolean
  readonly done?: (name: string) => void
}

export interface PruneKibitzerSidecarsResult {
  readonly pruned: readonly string[]
  readonly kept: readonly string[]
  readonly keptReasons: Readonly<Record<string, RetentionKeepReason>>
}

export async function pruneKibitzerSidecars(
  options: PruneKibitzerSidecarsOptions,
): Promise<PruneKibitzerSidecarsResult> {
  const now = options.now ?? Date.now
  const maxAgeMs = options.maxAgeMs ?? KIBITZER_SIDECAR_RETENTION_MS
  const owned = options.owned ?? new Set<string>()
  const root = kibitzerSidecarsRoot(options.recallDir)
  const names = await readdir(root).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT")
      options.warn?.("kibitzer sidecar sweep listing failed", { path: root, error: describe(error) })
    return [] as string[]
  })
  const pruned: string[] = []
  const keptReasons: Record<string, RetentionKeepReason> = {}
  for (const name of [...names].sort()) {
    const path = join(root, name)
    if (!name.startsWith(KIBITZER_SIDECAR_TOMBSTONE_PREFIX)) {
      if (options.skip?.(name) === true) continue
      if (options.admit?.() === false) break
    }
    const outcome = await visitSidecar(options, name, path, now, maxAgeMs, owned)
    if (outcome === "removed") pruned.push(name)
    else if (outcome !== undefined) keptReasons[name] = outcome
    if (!name.startsWith(KIBITZER_SIDECAR_TOMBSTONE_PREFIX)) options.done?.(name)
  }
  return { pruned, kept: Object.keys(keptReasons), keptReasons }
}

async function visitSidecar(
  options: PruneKibitzerSidecarsOptions,
  name: string,
  path: string,
  now: () => number,
  maxAgeMs: number,
  owned: ReadonlySet<string>,
): Promise<"removed" | RetentionKeepReason | undefined> {
  if (name.startsWith(KIBITZER_SIDECAR_TOMBSTONE_PREFIX)) {
    await remove(path, options.warn)
    return undefined
  }
  if (owned.has(name)) return "owned"
  if (!KIBITZER_ENCODED_SESSION_PATTERN.test(name)) return undefined
  const stats = await lstat(path).catch(() => undefined)
  if (stats === undefined || !stats.isDirectory()) return undefined
  if (!(await idleFor(path, now(), maxAgeMs))) return "recent"
  return claimAndRemove(path, kibitzerSidecarOwnerLockPathFor(options.locksDir, name), now(), maxAgeMs, options)
}

async function idleFor(dir: string, at: number, maxAgeMs: number): Promise<boolean> {
  const newest = await newestMtime(dir)
  return newest !== undefined && at - newest >= maxAgeMs
}

async function newestMtime(dir: string): Promise<number | undefined> {
  const own = await lstat(dir).then(
    (stats) => stats.mtimeMs,
    () => undefined,
  )
  if (own === undefined) return undefined
  let newest = own
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const stamp = await lstat(join(dir, name)).then(
      (stats) => stats.mtimeMs,
      () => undefined,
    )
    if (stamp !== undefined && stamp > newest) newest = stamp
  }
  return newest
}

async function claimAndRemove(
  dir: string,
  lockPath: string,
  at: number,
  maxAgeMs: number,
  options: PruneKibitzerSidecarsOptions,
): Promise<"removed" | RetentionKeepReason> {
  const warn = options.warn
  let record: LockRecord
  try {
    record = await createLockRecord(KIBITZER_SIDECAR_OWNER_LOCK_PURPOSE)
    await acquireLock(lockPath, record, { waitTimeoutMs: 0 })
  } catch (error) {
    if (!(error instanceof LockContentionError))
      warn?.("kibitzer sidecar sweep lock failed", { lockPath, error: describe(error) })
    return "locked"
  }
  let tombstone: string
  try {
    if (!(await idleFor(dir, at, maxAgeMs))) return "recent"
    tombstone = join(dirname(dir), `${KIBITZER_SIDECAR_TOMBSTONE_PREFIX}${basename(dir)}-${randomUUID()}`)
    try {
      await options.beforeClaimRename?.(dir, tombstone)
      await rename(dir, tombstone)
    } catch (error) {
      if (errorCode(error) === "ENOENT") return "changed-during-removal"
      warn?.("kibitzer sidecar sweep claim failed", { path: dir, error: describe(error) })
      return "claim-failed"
    }
  } finally {
    await releaseLock(lockPath, record).catch((error: unknown) => {
      warn?.("kibitzer sidecar sweep lock release failed", { lockPath, error: describe(error) })
    })
  }
  await options.beforeTombstoneDelete?.(tombstone)
  await remove(tombstone, warn)
  return "removed"
}

async function remove(path: string, warn: PruneKibitzerSidecarsOptions["warn"]): Promise<boolean> {
  try {
    await removeTree(path)
    return true
  } catch (error) {
    warn?.("kibitzer sidecar sweep removal failed", { path, error: describe(error) })
    return false
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export { claimAndRemove as claimKibitzerSidecar }
