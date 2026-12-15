// senpi `omo-senpi/src/components/memory/memory-retention-pass.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 번들 sidecar 없이 플러그인의 retention과 host sweep 모듈을 직접 가져온다.
import {
  DEFAULT_RUNTIME_MAX_BYTES,
  DEFAULT_RUNTIME_RETENTION,
  createRetentionHostSweepStep,
  retentionResumePending,
  runRuntimeRetention,
  summarizeRuntimeRetention,
  writeMaintenanceStamp,
  type ForeignMemoryRuntimeSettings,
  type RuntimeRetentionPolicy,
} from "./core/retention"
import type { MemoryIdentityPaths } from "./core/identity/layout"
import { createRepoMaintenanceHostSweepStep } from "./core/reflection/repo-maintenance-host-step"
import { sweepHostIdentities } from "./core/reflection/host-sweep"
import type { MemorySettings } from "../options"

import { resolveRuntimeMaxBytes, resolveRuntimeRetentionPolicy } from "./memory-runtime-retention"

export { retentionResumePending }

type Log = (message: string, data?: Record<string, unknown>) => void

export interface MaintenanceRetentionInput {
  readonly identity: string
  readonly paths: MemoryIdentityPaths
  readonly signal: AbortSignal
  readonly now: () => number
  readonly policy?: RuntimeRetentionPolicy
  readonly maxBytes?: number
  readonly settings?: MemorySettings
  readonly reflectionEnabled: boolean
  readonly isLiveSession?: (sessionId: string) => boolean
  readonly ownedSidecars?: ReadonlySet<string>
  readonly info?: Log
  readonly warn?: Log
}

export async function runMaintenanceRetention(input: MaintenanceRetentionInput): Promise<void> {
  const report = await runRuntimeRetention({
    paths: input.paths,
    policy:
      input.policy ??
      (input.settings === undefined
        ? DEFAULT_RUNTIME_RETENTION
        : resolveRuntimeRetentionPolicy(input.settings, input.identity)),
    maxBytes:
      input.maxBytes ??
      (input.settings === undefined
        ? DEFAULT_RUNTIME_MAX_BYTES
        : resolveRuntimeMaxBytes(input.settings, input.identity)),
    now: input.now,
    signal: input.signal,
    reflectionEnabled: input.reflectionEnabled,
    ...(input.isLiveSession === undefined ? {} : { isLiveSession: input.isLiveSession }),
    ...(input.ownedSidecars === undefined ? {} : { ownedSidecars: input.ownedSidecars }),
    warn: (message, fields) => input.warn?.(message, { identity: input.identity, ...fields }),
  })
  const summary = summarizeRuntimeRetention(report)
  if (summary.removed > 0 || report.skipped.length > 0 || report.cursor !== undefined) {
    input.info?.("omo-senpi memory runtime retention", { identity: input.identity, ...summary })
  }
  // 크기 측정이 예산을 넘긴 패스는 커서를 유지하고 다음 주기에 측정을 다시 시도한다.
  const capStalled = report.cap?.skipped.includes("measure-over-budget") === true
  if (report.cursor === undefined || capStalled)
    await writeMaintenanceStamp(input.paths.runtime, "retentionAt", input.now())
  if (report.cap !== undefined && report.cap.exceededBytes > 0) {
    const unfinished = [...(report.cap.cursor === undefined ? [] : ["budget"]), ...report.cap.skipped]
    input.warn?.(
      unfinished.length === 0
        ? "omo-senpi memory runtime cap exceeded, nothing evictable"
        : "omo-senpi memory runtime cap exceeded, eviction continues next pass",
      {
        identity: input.identity,
        overCapBytes: report.cap.exceededBytes,
        ...(unfinished.length === 0 ? {} : { reason: unfinished }),
        kept: report.cap.kept,
      },
    )
  }
}

const HOST_SWEEP_IDENTITIES_PER_PASS = 25
const HOST_SWEEP_SLICE_MS = 30_000

export interface MaintenanceHostSweepInput {
  readonly memoryRoot: string
  readonly settings?: ForeignMemoryRuntimeSettings
  readonly isHostedIdentity: (name: string) => boolean
  readonly repoMaintenance: { readonly minLooseObjects: number; readonly timeoutMs: number }
  readonly signal: AbortSignal
  readonly now: () => number
  readonly info?: Log
}

export async function runMaintenanceHostSweep(input: MaintenanceHostSweepInput): Promise<void> {
  const deadline = input.now() + HOST_SWEEP_SLICE_MS
  const result = await sweepHostIdentities({
    memoryRoot: input.memoryRoot,
    steps: [
      createRetentionHostSweepStep({
        ...(input.settings === undefined ? {} : { settings: input.settings }),
        isHostedIdentity: input.isHostedIdentity,
        now: input.now,
        signal: input.signal,
        deadline,
      }),
      createRepoMaintenanceHostSweepStep({
        isHostedIdentity: input.isHostedIdentity,
        ...input.repoMaintenance,
        signal: input.signal,
      }),
    ],
    maxIdentities: HOST_SWEEP_IDENTITIES_PER_PASS,
    budgetMs: HOST_SWEEP_SLICE_MS,
    now: input.now,
    signal: input.signal,
  })
  if (result.status === "swept" && result.lines.length > 0) {
    input.info?.("omo-senpi memory host sweep", {
      visited: result.visited.length,
      completed: result.completed,
      lines: result.lines,
    })
  }
}
