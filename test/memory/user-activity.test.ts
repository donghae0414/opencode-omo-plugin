import { expect, test } from "bun:test"
import { createMemoryUserActivity } from "../../src/memory/user-activity"

// omo `components/memory/user-activity.test.ts`의 reconcileOnce 사례이다. senpi 입력 이벤트(역할, 자식 환경, disposition) 사례는
// opencode에 그 이벤트가 없어서 옮기지 않았다. 사용자 입력은 `accept`로 알린다.
const SESSION = "activity-session"

test("#given concurrent settles #when rebind retires their reconciliation #then one pass runs and its late completion cannot mark the new session reconciled", async () => {
  const activity = createMemoryUserActivity()
  activity.accept(SESSION)
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  let calls = 0
  const reconcile = () => {
    calls += 1
    entered.resolve()
    return gate.promise
  }
  const first = activity.reconcileOnce(SESSION, reconcile)
  const second = activity.reconcileOnce(SESSION, reconcile)
  await entered.promise
  activity.reset(SESSION)
  gate.resolve()
  await Promise.all([first, second])
  expect(calls).toBe(1)
  expect(activity.hasReconciled(SESSION)).toBe(false)
})

test("#given a scheduled reconciliation #when rebind resets before it starts #then the retired callback never runs", async () => {
  const activity = createMemoryUserActivity()
  activity.accept(SESSION)
  let calls = 0
  const pending = activity.reconcileOnce(SESSION, async () => {
    calls += 1
  })
  activity.reset(SESSION)
  await pending
  expect(calls).toBe(0)
  expect(activity.hasReconciled(SESSION)).toBe(false)
})

test("#given a first reconciliation cut off by the settle budget #when the next settle comes #then it reconciles again and only then marks the session", async () => {
  // given
  const activity = createMemoryUserActivity()
  activity.accept(SESSION)
  let calls = 0
  const budget = new DOMException("Settle observer budget exhausted", "TimeoutError")
  await expect(
    activity.reconcileOnce(SESSION, async () => {
      calls += 1
      throw budget
    }),
  ).rejects.toBe(budget)
  expect(activity.hasReconciled(SESSION)).toBe(false)

  // when
  await activity.reconcileOnce(SESSION, async () => {
    calls += 1
  })
  await activity.reconcileOnce(SESSION, async () => {
    calls += 1
  })

  // then
  expect(calls).toBe(2)
  expect(activity.hasReconciled(SESSION)).toBe(true)
})

test("#given a session without user input #when it settles #then it does not reconcile", async () => {
  const activity = createMemoryUserActivity()
  let calls = 0
  await activity.reconcileOnce(SESSION, async () => {
    calls += 1
  })
  expect(calls).toBe(0)
  expect(activity.hasReconciled(SESSION)).toBe(false)
})
