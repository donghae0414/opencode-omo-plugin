// senpi `omo-senpi/src/components/memory/wiring-static.ts:279-292`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - opencode가 바인딩된 identity와 reconcile 함수를 제공한다.
import { formatStaleLockFixLines, reclaimDeadOwnerLocks, runStaleLockReaper, type StaleLockProbe } from "../core/reflection/stale-lock-reaper"
import type { MemoryIdentityContext } from "../context"

export async function runDoctorReflectionLockFix(
  identity: MemoryIdentityContext,
  options: {
    readonly dryRun: boolean
    readonly settle: () => Promise<void>
    readonly probe?: StaleLockProbe
  },
): Promise<readonly string[]> {
  const report = await runStaleLockReaper({
    runtimeDir: identity.identityPaths.runtime,
    settle: options.settle,
    dryRun: options.dryRun,
    ...(options.probe === undefined ? {} : { probe: options.probe }),
  })
  const locks = options.dryRun ? undefined : await reclaimDeadOwnerLocks(identity.identityPaths.locks)
  return formatStaleLockFixLines(identity.identity, report, locks)
}
