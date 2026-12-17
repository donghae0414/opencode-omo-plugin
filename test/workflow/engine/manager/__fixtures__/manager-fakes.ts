// omo packages/senpi-task/src/manager/__fixtures__/manager-fakes.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import type { RunnerOutcome } from "../../../../../src/workflow/engine/runners/in-process/child-handle"
import type { SuspensionReason } from "../../../../../src/workflow/engine/state"
import type { ManagedChildEvent, ManagedChildListener } from "../../../../../src/workflow/engine/manager/child-handle"
import type { ManagedChildHandle } from "../../../../../src/workflow/engine/manager/child-handle"

export type FakeHandle = {
  readonly handle: ManagedChildHandle
  settle: (outcome: RunnerOutcome) => void
  emit: (event: ManagedChildEvent) => void
  readonly steerCalls: string[]
  readonly followUpCalls: string[]
  subscribeCount(): number
  unsubscribeCount(): number
  parkWatchCount(): number
  park(reason: SuspensionReason): void
  waitForSubscription(): Promise<void>
  waitForUnsubscription(): Promise<void>
  selfResume(): void
}

export function makeHandle(
  taskId: string,
  pid?: number,
  effectiveModel?: { readonly provider: string; readonly id: string },
): FakeHandle {
  let resolveOutcome: (outcome: RunnerOutcome) => void = () => {}
  // Re-armable: each settle resolves the current cycle's promise and arms a fresh one for the next
  // tracking cycle, so a revived task (re-tracked under a new epoch) awaits its OWN completion.
  let outcome = new Promise<RunnerOutcome>((resolve) => {
    resolveOutcome = resolve
  })
  const steerCalls: string[] = []
  const followUpCalls: string[] = []
  const listeners = new Set<ManagedChildListener>()
  const parkWatches = new Set<(event: { readonly reason: SuspensionReason }) => void>()
  let subscribeCalls = 0
  let unsubscribeCalls = 0
  const subscriptionWaiters: Array<() => void> = []
  const unsubscriptionWaiters: Array<() => void> = []
  const resumedListeners = new Set<() => void>()
  const handle: ManagedChildHandle = {
    task_id: taskId,
    sessionId: `sess-${taskId}`,
    pid,
    ...(effectiveModel === undefined ? {} : { effectiveModel: () => effectiveModel }),
    steer: async (text) => {
      steerCalls.push(text)
    },
    followUp: async (text) => {
      followUpCalls.push(text)
    },
    abort: async () => {},
    subscribe: (listener) => {
      subscribeCalls += 1
      for (const resolve of subscriptionWaiters.splice(0)) resolve()
      listeners.add(listener)
      return () => {
        unsubscribeCalls += 1
        for (const resolve of unsubscriptionWaiters.splice(0)) resolve()
        listeners.delete(listener)
      }
    },
    onParked: (listener) => {
      parkWatches.add(listener)
      return () => parkWatches.delete(listener)
    },
    waitForOutcome: () => outcome,
    onSelfResumed: (listener) => {
      resumedListeners.add(listener)
      return () => resumedListeners.delete(listener)
    },
    lastAssistantText: () => undefined,
    dispose: async () => {},
  }
  const settle = (value: RunnerOutcome): void => {
    const resolveCurrent = resolveOutcome
    outcome = new Promise<RunnerOutcome>((resolve) => {
      resolveOutcome = resolve
    })
    resolveCurrent(value)
  }
  return {
    handle,
    settle,
    emit: (event) => {
      for (const listener of [...listeners]) listener(event)
    },
    steerCalls,
    followUpCalls,
    subscribeCount: () => subscribeCalls,
    unsubscribeCount: () => unsubscribeCalls,
    parkWatchCount: () => parkWatches.size,
    park: (reason) => {
      for (const listener of [...parkWatches]) listener({ reason })
    },
    waitForSubscription: () =>
      subscribeCalls > 0 ? Promise.resolve() : new Promise((resolve) => subscriptionWaiters.push(resolve)),
    waitForUnsubscription: () =>
      unsubscribeCalls > 0 ? Promise.resolve() : new Promise((resolve) => unsubscriptionWaiters.push(resolve)),
    selfResume: () => {
      for (const listener of [...resumedListeners]) listener()
    },
  }
}
