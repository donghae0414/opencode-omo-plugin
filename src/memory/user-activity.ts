// senpi omo-senpi `components/memory/user-activity.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: senpi `input`·`input_disposition` 이벤트 등록(`register`)과 `hasInput`은 옮기지 않았다. opencode에는 그 이벤트가 없다.
// 사용자 입력은 `register.ts`의 `prompt` 훅이 `accept`로 알린다(`reflection-wiring.ts`의 `prompted`).
/** Permission is local to this engine run, never restored from transcript history. */
export function createMemoryUserActivity() {
  const accepted = new Set<string>()
  const reconciled = new Set<string>()
  const inFlight = new Map<string, Promise<void>>()
  return {
    has: (sessionId: string): boolean => accepted.has(sessionId),
    hasReconciled: (sessionId: string): boolean => reconciled.has(sessionId),
    accept(sessionId: string): void {
      accepted.add(sessionId)
    },
    reset(sessionId: string): void {
      accepted.delete(sessionId)
      reconciled.delete(sessionId)
      inFlight.delete(sessionId)
    },
    async reconcileOnce(sessionId: string, reconcile: () => Promise<void>): Promise<void> {
      if (!accepted.has(sessionId) || reconciled.has(sessionId)) return
      const existing = inFlight.get(sessionId)
      if (existing !== undefined) return existing
      const task: Promise<void> = Promise.resolve()
        .then(() => {
          if (inFlight.get(sessionId) === task) return reconcile()
        })
        .then(() => {
          if (inFlight.get(sessionId) === task) reconciled.add(sessionId)
        })
        .finally(() => {
          if (inFlight.get(sessionId) === task) inFlight.delete(sessionId)
        })
      inFlight.set(sessionId, task)
      await task
    },
  }
}

export type MemoryUserActivity = ReturnType<typeof createMemoryUserActivity>
