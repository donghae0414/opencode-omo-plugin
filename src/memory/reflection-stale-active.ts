// senpi omo-senpi `components/memory/reflection-stale-active.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: omo는 stale-lock reaper를 memory 명령 sidecar 번들에서 늦게 읽는다. 이 플러그인은 번들을 나누지 않으므로 memory-core에서
// 바로 import한다. 그래서 sidecar를 읽지 못한 경우의 처리(`onLoadFailure`, `loadRuntime`)는 없다.
// Recovery of a reflection reservation whose holder died after this session already reconciled (#10377, #11976).
//
// Session-start reconciliation runs once per session (wiring.ts onSettled), so a holder that dies
// later leaves runtime/reflection/active.lock held, and every later request only queues behind it.
// The shared reaper (memory-core reflection/stale-lock-reaper.ts, also run by `omo doctor --fix`)
// decides, fail-closed, whether that holder is provably gone; a dead holder and the reapable stuck
// shapes (launch interrupted, processes dead, unreadable ledger) are settled by reconciliation, a torn
// lock is moved aside. Anything it cannot prove is reported with the next step, never silently kept.

import { classifyReflectionLockHolder, type ReflectionLockVerdict } from "./core/reflection/stale-holder"
import { type StaleLockProbe } from "./core/reflection/stale-lock-reaper"
import { dirname } from "node:path"

import { runStaleLockReaper } from "./core/reflection/stale-lock-reaper"

export type ActiveHolderVerdict = ReflectionLockVerdict
export type ActiveHolderSeams = StaleLockProbe

/** The shared decision (memory-core reflection/stale-holder.ts); `omo doctor` runs the same code. */
export function classifyActiveReflectionHolder(
  reflectionDir: string,
  seams: ActiveHolderSeams = {},
): Promise<ActiveHolderVerdict> {
  return classifyReflectionLockHolder(reflectionDir, seams)
}

export function staleReflectionLockNotice(
  _reflectionDir: string,
  verdict: { readonly runId: string; readonly reason: string },
): string {
  return `memory reflection is stuck on a stale lock: run ${verdict.runId} still holds it and ${verdict.reason}, so new reflection requests only queue. Next step: run /doctor; if no reflection run is active, run \`omo doctor --fix\`, which releases a provably dead holder and moves a torn lock aside.`
}

const NOT_RELEASED = "recovering it did not release the lock"

/**
 * Settles or reaps a provably gone holder; reports any other non-live holder. Returns the notice text
 * when the stuck state must be shown, and the run id it recovered when the lock was released.
 */
export async function recoverStaleReflectionHolder(input: {
  readonly reflectionDir: string
  readonly reconcile: () => Promise<void>
  readonly seams?: ActiveHolderSeams
  /** False once this session already tried to settle the run: report it instead of reconciling again. */
  readonly shouldReconcile?: (runId: string) => boolean
}): Promise<{ readonly verdict: ActiveHolderVerdict; readonly notice?: string; readonly recoveredRunId?: string }> {
  // No lock or a live holder is the reaper's "nothing to decide"; answering it here keeps the per-turn
  // check from loading the commands sidecar while no reflection lock needs recovery.
  const current = await classifyReflectionLockHolder(input.reflectionDir, input.seams ?? {})
  if (current.state === "none" || current.state === "live") return { verdict: current }
  const report = await runStaleLockReaper({
    runtimeDir: dirname(input.reflectionDir),
    settle: input.reconcile,
    ...(input.seams === undefined ? {} : { probe: input.seams }),
    ...(input.shouldReconcile === undefined ? {} : { shouldSettle: input.shouldReconcile }),
  })
  const { decision, before, after } = report
  if (decision.kind === "none") return { verdict: before }
  if (report.action === "settle-declined") {
    return {
      verdict: before,
      notice: staleReflectionLockNotice(input.reflectionDir, { runId: decision.runId, reason: NOT_RELEASED }),
    }
  }
  if (report.action === "settled" || report.action === "reaped") {
    if (after.state === "stuck")
      return { verdict: after, notice: staleReflectionLockNotice(input.reflectionDir, after) }
    if (after.state === "dead" && after.runId === decision.runId) {
      return {
        verdict: after,
        notice: staleReflectionLockNotice(input.reflectionDir, { runId: after.runId, reason: NOT_RELEASED }),
      }
    }
    return { verdict: before, recoveredRunId: decision.runId }
  }
  const reason = decision.kind === "stuck" ? decision.reason : NOT_RELEASED
  return { verdict: before, notice: staleReflectionLockNotice(input.reflectionDir, { runId: decision.runId, reason }) }
}

/**
 * The once-per-session reconcile: the reaper moves a torn active.lock aside first (reconciliation cannot read past
 * it), then reconciles. When the commands sidecar cannot load (a damaged install), the load failure is reported
 * and the reconcile still runs directly, so every session keeps reconciling once.
 */
export async function reconcileThroughStaleLockReaper(input: {
  readonly runtimeDir: string
  readonly reconcile: () => Promise<void>
  readonly probe?: StaleLockProbe
}): Promise<void> {
  await runStaleLockReaper({
    runtimeDir: input.runtimeDir,
    settle: input.reconcile,
    settleAlways: true,
    ...(input.probe === undefined ? {} : { probe: input.probe }),
  })
}
