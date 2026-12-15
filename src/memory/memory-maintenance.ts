// senpi `omo-senpi/src/components/memory/memory-maintenance.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 지연 import 대신 플러그인의 retention 패스를 직접 가져온다.
import { dirname } from "node:path"
import type { MemorySettings } from "../options"
import { existsSync } from "./core/fs/resilient"
import { GitMemoryRepo } from "./core/git"
import { sweepEmptyTranscriptJournals } from "./core/journal/sweep"
import { LockContentionError, createLockRecord, memoryMaintenanceLockPath, withLock } from "./core/locks"
import { readHostSweepState } from "./core/reflection/host-sweep"
import { readMaintenanceStamp, retentionCursorPath, writeMaintenanceStamp, type ForeignMemoryRuntimeSettings, type RuntimeRetentionPolicy } from "./core/retention"
import { retentionResumePending, runMaintenanceHostSweep, runMaintenanceRetention } from "./memory-retention-pass"
import type { MemoryIdentityContext } from "./context"

export interface MemoryMaintenanceLogger {
  info(message: string, data?: Record<string, unknown>): void
  warn(message: string, data?: Record<string, unknown>): void
}

export interface MemoryMaintenanceOptions {
  readonly logger?: MemoryMaintenanceLogger
  readonly createRepo?: (context: MemoryIdentityContext) => GitMemoryRepo
  readonly delayMs?: number
  readonly intervalMs?: number
  readonly minLooseObjects?: number
  readonly timeoutMs?: number
  readonly now?: () => number
  readonly isLiveSession?: (sessionId: string) => boolean
  readonly resolveRetention?: (context: MemoryIdentityContext) => RuntimeRetentionPolicy
  readonly reflectionEnabled?: (context: MemoryIdentityContext) => boolean
  readonly resolveMaxBytes?: (context: MemoryIdentityContext) => number
  readonly memorySettings?: (context: MemoryIdentityContext) => MemorySettings
  readonly ownedSidecars?: () => ReadonlySet<string>
  readonly hostSweep?: () => { readonly settings?: ForeignMemoryRuntimeSettings } | undefined
}

const HOST_SWEEP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000

export interface MemoryMaintenance {
  schedule(context: MemoryIdentityContext): void
  dispose(): void
  settled(): Promise<void>
}

const DEFAULT_DELAY_MS = 30_000
const DEFAULT_INTERVAL_MS = 12 * 60 * 60 * 1000
const DEFAULT_MIN_LOOSE_OBJECTS = 2_000
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000

export function createMemoryMaintenance(options: MemoryMaintenanceOptions = {}): MemoryMaintenance {
  const createRepo =
    options.createRepo ??
    ((context: MemoryIdentityContext) =>
      new GitMemoryRepo({ dir: context.identityPaths.repo, agentId: context.identity }))
  const delayMs = options.delayMs ?? DEFAULT_DELAY_MS
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  const minLooseObjects = options.minLooseObjects ?? DEFAULT_MIN_LOOSE_OBJECTS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = options.now ?? Date.now
  let abort = new AbortController()
  const scheduled = new Set<string>()
  const swept = new Set<string>()
  const timers = new Map<ReturnType<typeof setTimeout>, () => void>()
  const running = new Set<Promise<void>>()

  // 세션이 바로 끝나도 빈 저널 검사는 실행된다. 지연 타이머를 기다리지 않는다.
  async function sweepJournals(context: MemoryIdentityContext): Promise<void> {
    const result = await sweepEmptyTranscriptJournals({
      transcriptsDir: context.identityPaths.transcripts,
      now,
      ...(options.isLiveSession === undefined ? {} : { isLive: options.isLiveSession }),
    })
    if (result.removed.length > 0) {
      options.logger?.info("omo-senpi memory removed empty transcript journals", {
        identity: context.identity,
        removed: result.removed.length,
        reason: "no messages, no reflection state, idle 10+ minutes",
        kept: result.kept,
      })
    }
  }

  async function retentionDue(context: MemoryIdentityContext): Promise<boolean> {
    if (existsSync(retentionCursorPath(context.identityPaths.runtime)) &&
        await retentionResumePending(context.identityPaths.runtime)) return true
    const last = await readMaintenanceStamp(context.identityPaths.runtime, "retentionAt")
    return !(last !== undefined && now() - last < intervalMs)
  }

  async function retain(context: MemoryIdentityContext, signal: AbortSignal): Promise<void> {
    try {
      signal.throwIfAborted()
      await runMaintenanceRetention({
        identity: context.identity,
        paths: context.identityPaths,
        signal,
        now,
        ...(options.resolveRetention === undefined ? {} : { policy: options.resolveRetention(context) }),
        ...(options.resolveMaxBytes === undefined ? {} : { maxBytes: options.resolveMaxBytes(context) }),
        ...(options.memorySettings === undefined ? {} : { settings: options.memorySettings(context) }),
        reflectionEnabled: options.reflectionEnabled?.(context) ?? true,
        ...(options.isLiveSession === undefined ? {} : { isLiveSession: options.isLiveSession }),
        ...(options.ownedSidecars === undefined ? {} : { ownedSidecars: options.ownedSidecars() }),
        ...(options.logger === undefined
          ? {}
          : { info: options.logger.info.bind(options.logger), warn: options.logger.warn.bind(options.logger) }),
      })
    } catch (error) {
      if (signal.aborted) throw error
      options.logger?.warn("omo-senpi memory runtime retention failed", {
        identity: context.identity,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // 이 프로세스가 바인딩한 identity는 자체 패스에서 활성 세션과 프로젝트 설정을 사용한다.
  // 호스트 패스에서 이 identity를 다시 검사하지 않는다.
  const hosted = new Set<string>()

  async function sweepHost(context: MemoryIdentityContext, signal: AbortSignal): Promise<void> {
    const host = options.hostSweep?.()
    if (host === undefined) return
    const memoryRoot = dirname(dirname(context.identityPaths.root))
    const state = await readHostSweepState(memoryRoot)
    const completedAt = state.completedAt === undefined ? Number.NaN : Date.parse(state.completedAt)
    if (state.cursor === undefined && Number.isFinite(completedAt) && now() - completedAt < HOST_SWEEP_INTERVAL_MS)
      return
    signal.throwIfAborted()
    await runMaintenanceHostSweep({
      memoryRoot,
      ...(host.settings === undefined ? {} : { settings: host.settings }),
      isHostedIdentity: (name) => hosted.has(name),
      repoMaintenance: { minLooseObjects, timeoutMs },
      signal,
      now,
      ...(options.logger === undefined ? {} : { info: options.logger.info.bind(options.logger) }),
    })
  }

  async function run(context: MemoryIdentityContext, signal: AbortSignal): Promise<void> {
    if (!existsSync(context.identityPaths.repo)) return
    const record = await createLockRecord("memory-maintenance", { runId: `maintenance-${process.pid}` })
    try {
      await withLock(
        memoryMaintenanceLockPath(context.identityPaths.locks),
        record,
        async () => {
          signal.throwIfAborted()
          const runtimeDir = context.identityPaths.runtime
          const last = await readMaintenanceStamp(runtimeDir, "maintenanceAt")
          if (!(last !== undefined && now() - last < intervalMs)) {
            // reflection과 dream worktree가 공유하는 Git 설정은 바꾸지 않는다.
            await writeMaintenanceStamp(runtimeDir, "maintenanceAt", now())
            const result = await createRepo(context).maintain({ minLooseObjects, timeoutMs, signal })
            if (result.status === "packed") {
              options.logger?.info("omo-senpi memory repo packed", {
                identity: context.identity,
                looseObjectsBefore: result.looseObjectsBefore,
                looseObjectsAfter: result.looseObjectsAfter,
              })
            } else if (result.packsBefore !== result.packsAfter) {
              options.logger?.info("omo-senpi memory repo packs folded", {
                identity: context.identity,
                packsBefore: result.packsBefore,
                packsAfter: result.packsAfter,
              })
            }
          }
          if (await retentionDue(context)) await retain(context, signal)
          await sweepHost(context, signal).catch((error: unknown) => {
            if (signal.aborted) throw error
            options.logger?.warn("omo-senpi memory host sweep failed", {
              error: error instanceof Error ? error.message : String(error),
            })
          })
        },
        { waitTimeoutMs: 0 },
      )
    } catch (error) {
      if (error instanceof LockContentionError) return
      throw error
    }
  }

  return {
    schedule(context): void {
      hosted.add(context.identity)
      if (scheduled.has(context.identity)) return
      scheduled.add(context.identity)
      if (!swept.has(context.identity)) {
        swept.add(context.identity)
        const sweep: Promise<void> = sweepJournals(context)
          .catch((error: unknown) => {
            options.logger?.warn("omo-senpi memory empty transcript sweep failed", {
              identity: context.identity,
              error: error instanceof Error ? error.message : String(error),
            })
          })
          .finally(() => running.delete(sweep))
        running.add(sweep)
      }
      let finish = (): void => {}
      const pass = new Promise<void>((resolve) => {
        finish = resolve
      }).finally(() => running.delete(pass))
      running.add(pass)
      const timer = setTimeout(() => {
        timers.delete(timer)
        const signal = abort.signal
        void run(context, signal)
          .catch((error: unknown) => {
            if (signal.aborted) return
            options.logger?.warn("omo-senpi memory repo maintenance failed", {
              identity: context.identity,
              error: error instanceof Error ? error.message : String(error),
            })
          })
          .finally(finish)
      }, delayMs)
      timer.unref?.()
      timers.set(timer, finish)
    },
    dispose(): void {
      abort.abort()
      abort = new AbortController()
      for (const [timer, finish] of timers) {
        clearTimeout(timer)
        finish()
      }
      timers.clear()
      scheduled.clear()
    },
    async settled(): Promise<void> {
      await Promise.all([...running])
    },
  }
}
