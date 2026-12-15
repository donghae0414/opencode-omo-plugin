// omo 원본 omo-senpi `components/memory/wiring-shutdown.test.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// oh-my-openagent 4cda6c98f2의 reconcile-settle 단계(#12355)를 확인하는 케이스를 더했다.
// 바꾼 점: opencode의 종료 단계만 주입한다. 멈춘 작업은 가상 시계로 기한을 소진한다.
import { describe, expect, it } from "bun:test"
import type { ComponentLogger } from "../../src/memory/component-logger"
import { InFlightReads } from "../../src/memory/core/compile/in-flight-reads"
import { runMemorySessionShutdown, type MemorySessionShutdownParts } from "../../src/memory/memory-shutdown"
import { createShutdownDrain, shutdownDeadlineAt, type ShutdownDrain } from "../../src/memory/shutdown-drain"
import { withinDreamTest } from "./dream-trigger.test-support"

const SETTLED = { settled: async () => {} }

function shutdownParts(shutdownDrain: ShutdownDrain, work = new InFlightReads()): MemorySessionShutdownParts {
  return {
    shutdownDrain,
    maintenance: { ...SETTLED, dispose: () => {} },
    launches: SETTLED,
    work,
    cancelFacts: async () => {},
    resetSession: () => {},
    reconciling: undefined,
  }
}

describe("memory session shutdown budget", () => {
  it(
    "#given tracked memory work that never settles #when the session quits #then the drain's own steps run before that work spends the shared budget",
    async () => {

      const ran: string[] = []
      const drain = createShutdownDrain({
        steps: {
          flushJournal: async () => {
            ran.push("journal-flush")
          },
          enqueueFinalDelta: async () => {
            ran.push("facts-enqueue")
          },
          flushSkillsUsage: async () => {
            ran.push("skills-usage-flush")
          },
        },
      })
      drain.registerEvaluator(async () => {
        ran.push("shutdown-evaluator")
      })
      const work = new InFlightReads()
      const entered = Promise.withResolvers<void>()
      const held = Promise.withResolvers<void>()
      const tracked = work.track(async () => {
        entered.resolve()
        await held.promise
      })
      await withinDreamTest(entered.promise, "tracked memory work did not start")
      let clock = 0
      drain.registerEvaluator(() => { clock = 1_501 })

      try {
        await runMemorySessionShutdown(shutdownParts(drain, work), {
          reason: "quit",
          sessionId: "session-quit",
          deadlineAt: shutdownDeadlineAt(() => 0),
          now: () => clock,
        })
      } finally {
        held.resolve()
        await tracked
      }

      expect(ran).toEqual(["journal-flush", "facts-enqueue", "skills-usage-flush", "shutdown-evaluator"])
    },
    process.platform === "win32" ? 20_000 : 5_000,
  )

  it("#given a quit whose steps all completed #when a later settle of the same session hits the budget #then its warning carries no step of the finished shutdown", async () => {

    const warningCalls: { message: string; details?: unknown }[] = []
    const logger: ComponentLogger = {
      info: () => {},
      warn: (message, details) => {
        warningCalls.push({ message, details })
      },
      error: () => {},
    }
    let clock = 0
    const input = { reason: "quit", sessionId: "session-quit", deadlineAt: 1_000, now: () => clock } as const
    const drain = createShutdownDrain({
      logger,
      steps: { flushJournal: async () => {}, enqueueFinalDelta: async () => {}, flushSkillsUsage: async () => {} },
    })

    await runMemorySessionShutdown(shutdownParts(drain), input)
    clock = 2_000
    const settled = await drain.raceDetached(input, "late-settle", () => new Promise<void>(() => {}))

    expect(settled).toBe(false)
    expect(warningCalls.at(-1)?.details).toMatchObject({ step: "late-settle", completedSteps: [] })
  })

  it("#given the session's reflection reconcile never settles #when the session shuts down #then the drain waits on that retired pass in its own reconcile-settle step (#12355)", async () => {
    const warningCalls: { message: string; details?: unknown }[] = []
    const logger: ComponentLogger = {
      info: () => {},
      warn: (message, details) => {
        warningCalls.push({ message, details })
      },
      error: () => {},
    }
    const drain = createShutdownDrain({
      logger,
      steps: { flushJournal: async () => {}, enqueueFinalDelta: async () => {}, flushSkillsUsage: async () => {} },
    })
    // 끝나지 않는 reconcile이다. 기한을 넘긴 시계에서 drain은 그 단계 이름으로 경고하고 넘어간다.
    await runMemorySessionShutdown(
      { ...shutdownParts(drain), reconciling: new Promise<void>(() => {}) },
      { reason: "quit", sessionId: "session-quit", deadlineAt: 1_000, now: () => 2_000 },
    )

    expect(warningCalls.some((call) => (call.details as { step?: string } | undefined)?.step === "reconcile-settle")).toBe(true)
  })
})
