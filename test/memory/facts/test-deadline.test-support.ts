export const DEFAULT_TEST_TIMEOUT_MS = process.platform === "win32" ? 30_000 : 20_000

let startedAt = performance.now()
let declaredTimeoutMs = DEFAULT_TEST_TIMEOUT_MS

/**
 * Records the current test's own timeout when it declares one other than the suite default
 * (`test(name, fn, 15_000)`). bun:test exposes no per-test timeout to the running test, so a test that
 * declares one calls this first; until the next test starts, every budget-based wait uses it.
 */
export function useTestTimeout(timeoutMs: number): void {
  startedAt = performance.now()
  declaredTimeoutMs = timeoutMs
}

/** Leave the final tenth of the test budget for a named failure and fixture teardown. */
export function remainingTestTime(timeoutMs = declaredTimeoutMs): number {
  return Math.max(0, timeoutMs * 0.9 - (performance.now() - startedAt))
}
