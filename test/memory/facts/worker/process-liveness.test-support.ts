import type { ChildProcess } from "node:child_process"

/**
 * Resolves true once the child TERMINATED (`exit`, or the later `close`), false once `boundMs`
 * elapsed. Deliberately NOT gated on stdio close alone: `close` lags `exit` indefinitely when a
 * descendant inherited the child's stdio fds, and teardown must never stall - or report a false
 * "survived teardown" - behind pipes that carry no liveness of their own.
 */
export function exitedWithin(child: ChildProcess, boundMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolve) => {
    const timer = setTimeout(() => settle(false), boundMs)
    function settle(exited: boolean): void {
      clearTimeout(timer)
      child.off("exit", onDone)
      child.off("close", onDone)
      resolve(exited)
    }
    function onDone(): void {
      settle(true)
    }
    child.once("exit", onDone)
    child.once("close", onDone)
  })
}
