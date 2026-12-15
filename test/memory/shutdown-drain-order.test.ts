// omo 원본 omo-senpi `components/memory/shutdown-drain.test.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: 완료한 단계의 순서와 오류 처리 사례를 분리했다.
import { describe, expect, test } from "bun:test"
import { createShutdownDrain } from "../../src/memory/shutdown-drain"
import { SESSION, openBudget, recordingLogger, recordingSteps } from "./shutdown-drain.test-support"

describe("session shutdown drain order", () => {
  test("#given a quit shutdown with facts threshold met #when the drain runs #then it enqueues but never launches facts before evaluators", async () => {

    const order: string[] = []
    const signals: AbortSignal[] = []
    const drain = createShutdownDrain({ steps: recordingSteps(order) })
    drain.registerEvaluator(({ signal }) => {
      order.push("d1")
      signals.push(signal)
    })
    drain.registerEvaluator(async () => {
      order.push("d2")
    })

    await drain.run({ reason: "quit", sessionId: SESSION, deadlineAt: openBudget(0), now: () => 0 })

    expect(order).toEqual(["a", "b", "c-prime", "d1", "d2"])
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(true)
  })

  test("#given a reload shutdown #when the drain runs #then only the journal flush and the final enqueue run", async () => {

    const order: string[] = []
    const drain = createShutdownDrain({ steps: recordingSteps(order) })
    drain.registerEvaluator(() => {
      order.push("d1")
    })

    for (const reason of ["reload", "new", "resume", "fork"] as const) {
      await drain.run({ reason, sessionId: SESSION, deadlineAt: openBudget(0), now: () => 0 })
    }

    expect(order).toEqual(["a", "b", "a", "b", "a", "b", "a", "b"])
  })

  test("#given an evaluator that throws #when quit drains #then the throw is logged and the next evaluator still runs", async () => {

    const order: string[] = []
    const { logger, warnings } = recordingLogger()
    const drain = createShutdownDrain({ logger, steps: recordingSteps(order) })
    drain.registerEvaluator(() => {
      throw new Error("evaluator exploded")
    })
    drain.registerEvaluator(() => {
      order.push("d2")
    })

    await drain.run({ reason: "quit", sessionId: SESSION, deadlineAt: openBudget(0), now: () => 0 })

    expect(order).toEqual(["a", "b", "c-prime", "d2"])
    expect(warnings).toHaveLength(1)
  })

  test("#given a step that rejects #when the drain runs #then the drain still completes the remaining steps", async () => {

    const order: string[] = []
    const { logger, warnings } = recordingLogger()
    const drain = createShutdownDrain({
      logger,
      steps: recordingSteps(order, {
        flushJournal: async () => {
          throw new Error("journal flush failed")
        },
      }),
    })

    await drain.run({ reason: "quit", sessionId: SESSION, deadlineAt: openBudget(0), now: () => 0 })

    expect(order).toEqual(["b", "c-prime"])
    expect(warnings).toHaveLength(1)
  })
})
