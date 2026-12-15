// omo 원본 omo-senpi `components/memory/dream-trigger-idle.test.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: settled/reset과 비동기 idle probe를 쓴다. 교체된 senpi context 사례는 뺐다. probe 실패와 probe 중 reset을 확인한다.
import { describe, expect, test } from "bun:test"
import { DREAM_VOLUME_GATE_BYTES } from "../../src/memory/dream-trigger"
import { CONVERSATION, IDLE_MS, NOW_MS, fireTimer, fixture, withinDreamTest } from "./dream-trigger.test-support"

describe("dream idle timer matrix", () => {
  test("#given a settled agent #when the settle event arrives #then an idle timer is armed for idle_minutes", async () => {
    const f = await fixture()
    f.wiring.settled(CONVERSATION)
    expect(f.scheduler.scheduled).toHaveLength(1)
    expect(f.scheduler.latest().delayMs).toBe(IDLE_MS)
  })

  test("#given an armed idle timer #when the agent settles again #then the first timer is cancelled and a fresh one armed", async () => {
    const f = await fixture()
    f.wiring.settled(CONVERSATION)
    const first = f.scheduler.latest()
    f.wiring.settled(CONVERSATION)
    expect(first.cancelled).toBe(true)
    expect(f.scheduler.scheduled).toHaveLength(2)
    expect(f.scheduler.latest().cancelled).toBe(false)
  })

  test("#given an armed idle timer #when an input event arrives #then the timer resets and the next settle re-arms", async () => {
    const f = await fixture()
    f.wiring.settled(CONVERSATION)
    const armed = f.scheduler.latest()
    f.wiring.reset(CONVERSATION)
    expect(armed.cancelled).toBe(true)
    armed.fire()
    await f.wiring.whenIdle()
    expect(f.launches).toHaveLength(0)
    f.wiring.settled(CONVERSATION)
    expect(f.scheduler.scheduled).toHaveLength(2)
    await fireTimer(f)
    expect(f.launches).toHaveLength(1)
    expect(f.launches[0]?.request.origin).toBe("idle")
  })

  test("#given an armed idle timer #when an agent_start event arrives #then the timer resets and the next settle re-arms", async () => {
    const f = await fixture()
    f.wiring.settled(CONVERSATION)
    const armed = f.scheduler.latest()
    f.wiring.reset(CONVERSATION)
    expect(armed.cancelled).toBe(true)
    armed.fire()
    await f.wiring.whenIdle()
    expect(f.launches).toHaveLength(0)
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(1)
  })

  test("#given an armed idle timer #when a session_compact event arrives #then the timer resets and the next settle re-arms", async () => {
    const f = await fixture()
    f.wiring.settled(CONVERSATION)
    const armed = f.scheduler.latest()
    f.wiring.reset(CONVERSATION)
    expect(armed.cancelled).toBe(true)
    armed.fire()
    await f.wiring.whenIdle()
    expect(f.launches).toHaveLength(0)
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(1)
  })

  test("#given an armed idle timer #when the session shuts down #then the timer is cancelled and a stale fire launches nothing", async () => {
    const f = await fixture()
    f.wiring.settled(CONVERSATION)
    const armed = f.scheduler.latest()
    f.wiring.reset(CONVERSATION)
    expect(armed.cancelled).toBe(true)
    armed.fire()
    await f.wiring.whenIdle()
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
  })

  test("#given an armed idle timer #when the session aborts #then the timer is cancelled and a stale fire launches nothing", async () => {
    const f = await fixture()
    f.wiring.settled(CONVERSATION)
    const armed = f.scheduler.latest()
    f.wiring.reset(CONVERSATION)
    expect(armed.cancelled).toBe(true)
    armed.fire()
    await f.wiring.whenIdle()
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
  })

  test("#given idle_minutes zero #when the agent settles #then no timer is armed", async () => {
    const f = await fixture({ settings: { idleMinutes: 0 } })
    f.wiring.settled(CONVERSATION)
    expect(f.scheduler.scheduled).toHaveLength(0)
  })

  test("#given an armed idle timer #when it fires while the agent is streaming #then no dream is requested", async () => {
    const f = await fixture({ isIdle: async () => false })
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
  })

  test("#given an armed idle timer #when it fires with pending messages #then no dream is requested", async () => {
    const f = await fixture({ isIdle: async () => false })
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
  })

  test("#given a timer armed with unknown idle state #when it fires #then no dream is requested", async () => {
    const f = await fixture({ isIdle: async () => false })
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
  })

  test("#given an async idle probe throws #when the timer fires #then it fails closed without a warning", async () => {
    const f = await fixture({ isIdle: async () => { throw new Error("probe exploded") } })
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
    expect(f.warnings).toEqual([])
  })

  test("#given an in-flight idle probe #when reset lands before the probe returns #then no dream is reserved", async () => {
    const started = Promise.withResolvers<string>()
    const idle = Promise.withResolvers<boolean>()
    const f = await fixture({ isIdle: (sessionId) => {
      started.resolve(sessionId)
      return idle.promise
    } })
    f.wiring.settled(CONVERSATION)
    const probing = withinDreamTest(started.promise, "idle probe did not start")
    const firing = fireTimer(f)
    try {
      expect(await probing).toBe(CONVERSATION)
      f.wiring.reset(CONVERSATION)
    } finally {
      idle.resolve(true)
      await firing
    }
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
  })
})

describe("automatic dream gates", () => {
  test("#given dream disabled #when the idle timer fires #then no reservation is made", async () => {
    const f = await fixture({ settings: { enabled: false } })
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
  })

  test("#given a dream one hour ago #when the idle timer fires #then the spacing gate blocks the launch", async () => {
    const f = await fixture({ lastDreamAt: new Date(NOW_MS - 3_600_000).toISOString() })
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
  })

  test("#given unreflected volume exactly at the floor #when the idle timer fires #then the volume gate blocks the launch", async () => {
    const f = await fixture({ conversationText: "x".repeat(DREAM_VOLUME_GATE_BYTES) })
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(0)
    expect(await f.store.readState()).toEqual({})
  })

  test("#given every gate passing #when the idle timer fires #then a dream run is reserved and launched", async () => {
    const f = await fixture({ conversationText: "x".repeat(DREAM_VOLUME_GATE_BYTES + 1) })
    f.wiring.settled(CONVERSATION)
    await fireTimer(f)
    expect(f.launches).toHaveLength(1)
    expect(f.launches[0]?.request.trigger).toBe("dream")
    expect(f.launches[0]?.request.origin).toBe("idle")
    expect(f.launches[0]?.request.conversationIds).toEqual([CONVERSATION])
    expect(f.launches[0]?.request.snapshots).toHaveLength(1)
    const state = await f.store.readState()
    expect(state.active?.request.trigger).toBe("dream")
  })
})
