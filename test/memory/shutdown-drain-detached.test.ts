// omo 원본 omo-senpi `components/memory/shutdown-drain.test.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: detached 단계 사례를 분리한다. 후속 작업과 로그는 기한을 두고 기다린다. 기한 초과는 실제 50 ms를 기다리지 않는다.
// 시계를 기한에 둔다(남은 시간 0). 안에서 끝나는 작업은 microtask에서 끝나므로 0 ms 타이머보다 항상 먼저 끝난다.
import { describe, expect, test } from "bun:test"
import type { ComponentLogger } from "../../src/memory/component-logger"
import { createShutdownDrain } from "../../src/memory/shutdown-drain"
import { withinDreamTest } from "./dream-trigger.test-support"
import { SESSION, recordingLogger, recordingSteps, type LogCall } from "./shutdown-drain.test-support"

describe("session shutdown detached work", () => {
  test("#given a pre-drain await that never resolves #when it is raced detached #then the handler returns at the deadline with the budget warning and the steps after it still run", async () => {

    const order: string[] = []
    const { logger, warningCalls } = recordingLogger()
    const input = { reason: "quit", sessionId: SESSION, deadlineAt: 50, now: () => 50 } as const
    const drain = createShutdownDrain({ logger, steps: recordingSteps(order) })
    drain.registerEvaluator(() => {
      order.push("d1")
    })
    let entered = false

    const raced = await drain.raceDetached(input, "kibitzer-shutdown", () => {
      entered = true
      return new Promise<void>(() => {})
    })
    // 경주한 단계와 달리 drain 단계에는 아직 기한이 남아 있다.
    await drain.run({ ...input, now: () => 0 }, { journalFlushed: true })


    expect(entered).toBe(true)
    expect(raced).toBe(false)
    expect(warningCalls).toEqual([
      {
        message: "memory shutdown drain hit its budget",
        details: {
          step: "kibitzer-shutdown",
          reason: "quit",
          sessionId: SESSION,
          remainingMs: 0,
          completedSteps: [],
        },
      },
    ])
    expect(order).toEqual(["b", "c-prime", "d1"])
  })

  test("#given a detached pre-drain await abandoned at the deadline #when it finally settles #then its continuation still runs to completion", async () => {

    const order: string[] = []
    const { logger } = recordingLogger()
    const drain = createShutdownDrain({ logger, steps: recordingSteps(order) })
    const release = Promise.withResolvers<void>()
    const released = Promise.withResolvers<string>()

    const raced = await drain.raceDetached(
      { reason: "quit", sessionId: SESSION, deadlineAt: 50, now: () => 50 },
      "kibitzer-shutdown",
      async () => {
        await release.promise
        released.resolve("lease released")
      },
    )

    expect(raced).toBe(false)
    release.resolve()
    expect(await withinDreamTest(released.promise, "detached continuation did not finish")).toBe("lease released")
  })

  test("#given a detached pre-drain await that rejects after the deadline #when it settles #then the failure is warned with its step instead of surfacing unhandled", async () => {

    const order: string[] = []
    const failures: LogCall[] = []
    const warned = Promise.withResolvers<LogCall>()
    const logger: ComponentLogger = {
      info: () => {},
      warn: (message, details) => {
        if (message !== "memory shutdown drain detached step failed") return
        failures.push({ message, details })
        warned.resolve({ message, details })
      },
      error: () => {},
    }
    const drain = createShutdownDrain({ logger, steps: recordingSteps(order) })
    const release = Promise.withResolvers<void>()

    await drain.raceDetached(
      { reason: "reload", sessionId: SESSION, deadlineAt: 50, now: () => 50 },
      "facts-cancel",
      async () => {
        await release.promise
        throw new Error("cancel exploded")
      },
    )
    release.resolve()

    expect(await withinDreamTest(warned.promise, "detached rejection was not logged")).toEqual({
      message: "memory shutdown drain detached step failed",
      details: { step: "facts-cancel", reason: "reload", sessionId: SESSION, error: "Error: cancel exploded" },
    })
    expect(failures).toHaveLength(1)
  })

  test("#given a detached pre-drain await that completes inside the budget #when a later one expires #then the completed step is reported as done", async () => {

    const order: string[] = []
    const { logger, warningCalls } = recordingLogger()
    const input = { reason: "quit", sessionId: SESSION, deadlineAt: 50, now: () => 50 } as const
    const drain = createShutdownDrain({ logger, steps: recordingSteps(order) })

    const first = await drain.raceDetached(input, "kibitzer-shutdown", async () => {
      order.push("kibitzer")
    })
    const second = await drain.raceDetached(input, "facts-cancel", () => new Promise<void>(() => {}))

    expect(first).toBe(true)
    expect(second).toBe(false)
    expect(order).toEqual(["kibitzer"])
    expect(warningCalls).toEqual([
      {
        message: "memory shutdown drain hit its budget",
        details: {
          step: "facts-cancel",
          reason: "quit",
          sessionId: SESSION,
          remainingMs: 0,
          completedSteps: ["kibitzer-shutdown"],
        },
      },
    ])
  })

  test("#given settles raced around the drain #when a post-drain settle exhausts the budget #then its warning lists every completed step", async () => {

    const order: string[] = []
    const { logger, warningCalls } = recordingLogger()
    let clock = 0
    const input = { reason: "quit", sessionId: SESSION, deadlineAt: 1_000, now: () => clock } as const
    const drain = createShutdownDrain({ logger, steps: recordingSteps(order) })


    expect(await drain.raceDetached(input, "maintenance-settle", async () => {})).toBe(true)
    expect(await drain.raceDetached(input, "status-settle", async () => {})).toBe(true)
    await drain.run(input, { journalFlushed: true })
    clock = 2_000
    expect(await drain.raceDetached(input, "reflection-launch-settle", () => new Promise<void>(() => {}))).toBe(false)


    expect(warningCalls.at(-1)?.details).toMatchObject({
      completedSteps: expect.arrayContaining(["maintenance-settle", "status-settle", "journal-flush", "facts-enqueue", "skills-usage-flush"]),
    })
    expect(order).toEqual(["b", "c-prime"])


    drain.releaseDetached(SESSION)
    expect(await drain.raceDetached(input, "memory-work-settle", () => new Promise<void>(() => {}))).toBe(false)
    expect(warningCalls.at(-1)?.details).toMatchObject({ completedSteps: [] })
  })

})
