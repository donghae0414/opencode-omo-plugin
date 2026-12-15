// omo 원본 omo-senpi `components/memory/shutdown-drain.test.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: 호스트 전용 한도 검사는 뺐다. 종료 단계 순서와 detached 단계는 별도 파일에 둔다.
import { describe, expect, test } from "bun:test"
import { SESSION_SHUTDOWN_DRAIN_BUDGET_MS, createShutdownDrain, shutdownDeadlineAt } from "../../src/memory/shutdown-drain"
import { SESSION, recordingLogger, recordingSteps } from "./shutdown-drain.test-support"

describe("session shutdown drain budget", () => {
  test("#given the drain budget #when a handler derives its deadline #then it is exactly 1500ms after the start instant", () => {

    const startedAt = 10_000

    const deadlineAt = shutdownDeadlineAt(() => startedAt)

    expect(SESSION_SHUTDOWN_DRAIN_BUDGET_MS).toBe(1500)
    expect(deadlineAt).toBe(11_500)
  })

  test("#given an in-drain step exhausts the budget #when quit drains #then it warns with timing and completed steps", async () => {

    const order: string[] = []
    const { logger, warningCalls } = recordingLogger()
    let clock = 0
    const stalled = new Promise<void>(() => {})
    const drain = createShutdownDrain({
      logger,
      steps: recordingSteps(order, {
        enqueueFinalDelta: async () => {
          clock = SESSION_SHUTDOWN_DRAIN_BUDGET_MS
          await stalled
        },
      }),
    })

    await drain.run({
      reason: "quit",
      sessionId: SESSION,
      deadlineAt: SESSION_SHUTDOWN_DRAIN_BUDGET_MS,
      now: () => clock,
    })

    expect(warningCalls).toHaveLength(1)
    expect(warningCalls[0]).toEqual({
      message: "memory shutdown drain hit its budget",
      details: {
        step: "facts-enqueue",
        reason: "quit",
        sessionId: SESSION,
        remainingMs: 0,
        completedSteps: ["journal-flush"],
      },
    })
  })

  test("#given the budget is already spent when the drain starts #when quit drains #then the skipped journal flush raises an error-level alarm instead of a warning", async () => {

    const order: string[] = []
    const { logger, warningCalls, errorCalls } = recordingLogger()
    const drain = createShutdownDrain({ logger, steps: recordingSteps(order) })

    await drain.run({
      reason: "quit",
      sessionId: SESSION,
      deadlineAt: SESSION_SHUTDOWN_DRAIN_BUDGET_MS,
      now: () => SESSION_SHUTDOWN_DRAIN_BUDGET_MS,
    })


    expect(order).toEqual([])
    expect(errorCalls).toEqual([
      {
        message: "memory shutdown drain skipped the journal flush",
        details: {
          step: "journal-flush",
          reason: "quit",
          sessionId: SESSION,
          remainingMs: 0,
          completedSteps: [],
        },
      },
    ])
    expect(warningCalls).toHaveLength(0)
  })

  test("#given the journal flush itself stalls past the deadline #when quit drains #then the aborted flush raises the error-level alarm", async () => {

    const order: string[] = []
    const { logger, warningCalls, errorCalls } = recordingLogger()
    let clock = 0
    const stalled = new Promise<void>(() => {})
    const drain = createShutdownDrain({
      logger,
      steps: recordingSteps(order, {
        flushJournal: async () => {
          order.push("a")
          clock = SESSION_SHUTDOWN_DRAIN_BUDGET_MS
          await stalled
        },
      }),
    })

    await drain.run({
      reason: "quit",
      sessionId: SESSION,
      deadlineAt: SESSION_SHUTDOWN_DRAIN_BUDGET_MS,
      now: () => clock,
    })

    expect(order).toEqual(["a"])
    expect(errorCalls).toHaveLength(1)
    expect(errorCalls[0]?.message).toBe("memory shutdown drain skipped the journal flush")
    expect(warningCalls).toHaveLength(0)
  })

  test("#given only optional tail work is dropped #when the journal flush completes #then no journal-loss alarm fires", async () => {

    const order: string[] = []
    const { logger, infos, errorCalls } = recordingLogger()
    let clock = 0
    const drain = createShutdownDrain({
      logger,
      steps: recordingSteps(order, {
        flushSkillsUsage: async () => {
          order.push("c-prime")
          clock = SESSION_SHUTDOWN_DRAIN_BUDGET_MS
        },
      }),
    })
    let evaluated = false
    drain.registerEvaluator(() => {
      evaluated = true
    })

    await drain.run({
      reason: "quit",
      sessionId: SESSION,
      deadlineAt: SESSION_SHUTDOWN_DRAIN_BUDGET_MS,
      now: () => clock,
    })


    expect(order).toEqual(["a", "b", "c-prime"])
    expect(evaluated).toBe(false)
    expect(errorCalls).toHaveLength(0)
    expect(infos[0]?.message).toBe("memory shutdown drain deferred optional work")
  })

  test("#given the budget is consumed before shutdown evaluation #when quit drains #then optional work is deferred at info severity", async () => {

    const order: string[] = []
    const { logger, infos, warningCalls } = recordingLogger()
    let clock = 0
    const drain = createShutdownDrain({
      logger,
      steps: recordingSteps(order, {
        flushSkillsUsage: async () => {
          order.push("c-prime")
          clock = SESSION_SHUTDOWN_DRAIN_BUDGET_MS
        },
      }),
    })
    let evaluated = false
    drain.registerEvaluator(() => {
      evaluated = true
    })

    await drain.run({
      reason: "quit",
      sessionId: SESSION,
      deadlineAt: SESSION_SHUTDOWN_DRAIN_BUDGET_MS,
      now: () => clock,
    })

    expect(evaluated).toBe(false)
    expect(infos).toEqual([
      {
        message: "memory shutdown drain deferred optional work",
        details: {
          step: "shutdown-evaluator",
          reason: "quit",
          sessionId: SESSION,
          remainingMs: 0,
          completedSteps: ["journal-flush", "facts-enqueue", "skills-usage-flush"],
        },
      },
    ])
    expect(warningCalls).toHaveLength(0)
  })

  test("#given a step that stalls two seconds on the injected clock #when quit drains #then it returns inside the budget and no later step starts", async () => {

    const order: string[] = []
    const { logger, warnings } = recordingLogger()
    let clock = 0
    let releaseStall: (() => void) | undefined
    const stalled = new Promise<void>((resolve) => {
      releaseStall = resolve
    })
    const drain = createShutdownDrain({
      logger,
      steps: recordingSteps(order, {
        enqueueFinalDelta: async () => {
          order.push("b")
          clock += 2_000
          await stalled
          order.push("b-late")
        },
      }),
    })
    drain.registerEvaluator(() => {
      order.push("d1")
    })
    const startedAt = clock
    const deadlineAt = shutdownDeadlineAt(() => startedAt)

    await drain.run({ reason: "quit", sessionId: SESSION, deadlineAt, now: () => clock })
    expect(clock).toBeGreaterThan(deadlineAt)
    expect(order).toEqual(["a", "b"])
    expect(warnings).toHaveLength(1)
    releaseStall?.()
    await stalled
  })

  test("#given an aborted budget #when the stalled step finally settles #then no step that had not started ever starts", async () => {

    const order: string[] = []
    let clock = 0
    let releaseStall: (() => void) | undefined
    const stalled = new Promise<void>((resolve) => {
      releaseStall = resolve
    })
    let observedSignal: AbortSignal | undefined
    const drain = createShutdownDrain({
      steps: recordingSteps(order, {
        flushJournal: async (_sessionId, signal) => {
          order.push("a")
          observedSignal = signal
          clock += 2_000
          await stalled
        },
      }),
    })
    drain.registerEvaluator(() => {
      order.push("d1")
    })

    await drain.run({ reason: "quit", sessionId: SESSION, deadlineAt: shutdownDeadlineAt(() => 0), now: () => clock })
    releaseStall?.()
    await stalled

    expect(observedSignal?.aborted).toBe(true)
    expect(order).toEqual(["a"])
  })

  test("#given several shutdown evaluators that all stall forever #when quit drains #then only the first is admitted and the run stays inside the budget", async () => {

    const order: string[] = []
    let clock = 0
    const drain = createShutdownDrain({ steps: recordingSteps(order) })
    for (let index = 1; index <= 3; index += 1) {
      drain.registerEvaluator(async () => {
        order.push(`d${index}`)
        clock = SESSION_SHUTDOWN_DRAIN_BUDGET_MS
        await new Promise<void>(() => {})
      })
    }

    await drain.run({ reason: "quit", sessionId: SESSION, deadlineAt: shutdownDeadlineAt(() => 0), now: () => clock })


    expect(order).toEqual(["a", "b", "c-prime", "d1"])
  })
})
