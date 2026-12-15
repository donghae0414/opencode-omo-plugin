// senpi omo-senpi `components/memory/trigger-wiring.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: opencode의 정상 idle과 받아들인 압축만 전달한다. senpi 등록, 거부된 압축, agent_end 결과, 수동 예약 검사는 제외했다.
import { describe, expect, test } from "bun:test"
import { createReflectionTriggerWiring, type ReflectionTriggerSession } from "../../src/memory/trigger-wiring.ts"
import { CONVERSATION, fixture } from "./trigger-wiring.test-support"

describe("reflection trigger wiring compaction observers", () => {
  test("#given an accepted compaction #when the event fires #then the observer is told which conversation was rewritten", async () => {
    // 준비
    const observed: string[] = []
    const { wiring } = await fixture({
      stepCount: 0,
      onCompactionAccepted: (conversationId) => observed.push(conversationId),
    })

    // 실행
    wiring.compacted(CONVERSATION)

    // 확인
    expect(observed).toEqual([CONVERSATION])
  })

  test("#given an observer that throws #when a compaction is accepted #then the reflection flag is still recorded", async () => {
    // 준비
    const { wiring, ledger } = await fixture({
      stepCount: 0,
      onCompactionAccepted: () => {
        throw new Error("observer exploded")
      },
    })

    // 실행
    wiring.compacted(CONVERSATION)

    // 확인
    expect(ledger.pendingCompaction).toBe(true)
  })
})

describe("reflection trigger wiring", () => {
  test("#given a met step threshold #when a clean run settles #then exactly one step-count launch fires", async () => {
    const { wiring, launches, store } = await fixture({ stepCount: 1 })

    await wiring.settled(CONVERSATION)

    expect(launches).toHaveLength(1)
    expect(launches[0]?.trigger).toBe("step-count")
    expect(launches[0]?.conversationIds).toEqual([CONVERSATION])
    expect(launches[0]?.snapshots[0]?.snapshot.end_message_id).toBe("assistant-2")
    expect((await store.readState()).active?.request.trigger).toBe("step-count")
  })

  test("#given a zero step threshold #when a clean run settles #then nothing ever launches", async () => {
    const { wiring, launches, store } = await fixture({ stepCount: 0, onCompaction: false, steps: 5 })

    await wiring.settled(CONVERSATION)

    expect(launches).toEqual([])
    expect((await store.readState()).active).toBeUndefined()
  })

  test("#given an accepted compaction #when the event fires #then it only records the pending flag and never launches", async () => {
    const { wiring, ledger, launches, store } = await fixture({ stepCount: 0 })

    wiring.compacted(CONVERSATION)

    expect(ledger.pendingCompaction).toBe(true)
    expect(launches).toEqual([])
    expect((await store.readState()).active).toBeUndefined()
  })

  test("#given a pending compaction #when the next normal turn settles #then the flag is consumed exactly once", async () => {
    const { wiring, ledger, launches } = await fixture({ stepCount: 0 })

    wiring.compacted(CONVERSATION)

    expect(launches).toEqual([])
    expect(ledger.pendingCompaction).toBe(true)

    await wiring.settled(CONVERSATION)

    expect(launches).toHaveLength(1)
    expect(launches[0]?.trigger).toBe("compaction")
    expect(ledger.pendingCompaction).toBe(false)

    await wiring.settled(CONVERSATION)

    expect(launches).toHaveLength(1)
  })

  test("#given compaction and the step threshold ready in the same settle #when it is evaluated #then exactly one run launches", async () => {
    const { wiring, launches, store } = await fixture({ stepCount: 1, steps: 3 })

    wiring.compacted(CONVERSATION)
    await wiring.settled(CONVERSATION)

    expect(launches).toHaveLength(1)
    expect(launches[0]?.trigger).toBe("compaction")
    expect((await store.readState()).active?.request.trigger).toBe("compaction")
    expect((await store.readState()).pending).toBeUndefined()
  })

  test("#given repeated successful settles before the active run completes #when they are evaluated #then one launch fires and pending collapses to a single record", async () => {
    const { wiring, launches, store } = await fixture({ stepCount: 1, steps: 3 })

    await wiring.settled(CONVERSATION)
    wiring.compacted(CONVERSATION)
    await wiring.settled(CONVERSATION)
    await wiring.settled(CONVERSATION)
    await wiring.settled(CONVERSATION)

    const state = await store.readState()
    expect(launches).toHaveLength(1)
    expect(launches[0]?.trigger).toBe("step-count")
    expect(state.active?.request.trigger).toBe("step-count")
    expect(state.pending?.request.trigger).toBe("compaction")
  })

  test("#given a launch handler that never settles #when a run settles #then the event handler still completes", async () => {
    const { wiring } = await fixture({ stepCount: 1, onLaunch: () => new Promise<never>(() => {}) })

    const dispatched = await wiring.settled(CONVERSATION).then(() => "completed")

    expect(dispatched).toBe("completed")
  })

  test("#given no launch handler #when a run settles #then the reservation still happens without throwing", async () => {
    const { wiring, store } = await fixture({ stepCount: 1, withoutLaunchHandler: true })

    await wiring.settled(CONVERSATION)

    expect((await store.readState()).active?.request.trigger).toBe("step-count")
  })

  test("#given no bound memory session #when events fire #then the wiring stays inert", async () => {
    const { wiring, launches, logs } = await fixture({ stepCount: 1, session: undefined })

    wiring.compacted(CONVERSATION)
    await wiring.settled(CONVERSATION)

    expect(launches).toEqual([])
    expect(logs).toEqual([])
  })

  test("#given an engine failure #when a run settles #then the host handler resolves and the failure is logged once", async () => {
    const base = await fixture({ stepCount: 1 })
    const session: ReflectionTriggerSession = {
      conversationId: "missing-conversation",
      ledger: base.ledger,
      engine: base.store,
    }
    const logs: Array<{ level: string; message: string; details?: unknown }> = []
    const wiring = createReflectionTriggerWiring({
      resolveSession: () => session,
      onLaunch: () => {
        throw new Error("must not launch")
      },
      logger: {
        info: (message, details) => logs.push({ level: "info", message, details }),
        warn: (message, details) => logs.push({ level: "warn", message, details }),
        error: (message, details) => logs.push({ level: "error", message, details }),
      },
    })

    await wiring.settled(CONVERSATION)

    expect(logs.filter((entry) => entry.level === "warn")).toHaveLength(1)
    expect(base.launches).toEqual([])
  })

  test("#given reflection disabled #when a clean run settles #then no reservation is made and no launch fires", async () => {
    const { wiring, launches, store } = await fixture({ stepCount: 1, enabled: false })

    await wiring.settled(CONVERSATION)

    expect(launches).toEqual([])
    expect((await store.readState()).active).toBeUndefined()
  })

  test("#given reflection disabled #when a pending compaction is consumed at settle #then no compaction launch fires", async () => {
    const { wiring, launches, store, ledger } = await fixture({ stepCount: 1, enabled: false })

    wiring.compacted(CONVERSATION)
    await wiring.settled(CONVERSATION)

    expect(ledger.pendingCompaction).toBe(false)
    expect(launches).toEqual([])
    expect((await store.readState()).active).toBeUndefined()
  })

  test("#given reflection enabled #when a clean run settles #then the launch fires exactly as before", async () => {
    const { wiring, launches } = await fixture({ stepCount: 1, enabled: true })

    await wiring.settled(CONVERSATION)

    expect(launches).toHaveLength(1)
    expect(launches[0]?.trigger).toBe("step-count")
  })
})
