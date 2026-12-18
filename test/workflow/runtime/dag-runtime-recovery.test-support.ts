// omo dag-runtime-recovery.test-support.ts의 호스트 상수와 노드 구성이다.
import type { DagLeaseWatchTimerHandle, DagLeaseWatchTimers } from "../../../src/workflow/engine/dag/index"
import { LongRunningTaskManager } from "../engine/dag/__fixtures__/reattached-run"
import { withPauseMethods } from "./run-pause.test-support"

export const FOREIGN_HOST_PID = 2_147_483_647
export function dagNode(id: string, dependsOn?: readonly string[]) {
  return { id, prompt: id, subagent_type: "explore", model: "omo-mock/mock-1", ...(dependsOn === undefined ? {} : { dependsOn }) }
}
export function fakeTaskManager() {
  return withPauseMethods(Object.assign(new LongRunningTaskManager(), { registerOwnerResumeFence: () => () => undefined }))
}
export async function within<T>(promise: Promise<T>, step: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out: ${step}`)), 3000)
    })])
  } finally { clearTimeout(timer) }
}
export class ManualTimers implements DagLeaseWatchTimers {
  readonly #timers = new Map<number, () => void>()
  #next = 0

  set(callback: () => void): number {
    this.#next += 1
    this.#timers.set(this.#next, callback)
    return this.#next
  }

  clear(handle: DagLeaseWatchTimerHandle): void {
    if (typeof handle === "number") this.#timers.delete(handle)
  }

  pending(): number {
    return this.#timers.size
  }

  tick(): void {
    const due = [...this.#timers.values()]
    this.#timers.clear()
    for (const callback of due) callback()
  }
}

