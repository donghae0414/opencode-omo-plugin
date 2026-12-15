// omo 원본 omo-senpi `components/memory/shutdown-drain.ts`(oh-my-openagent 4cda6c98f2)를 바꾸지 않고 이식했다(오너 결정 B3b-Q3).
// 이 플러그인은 opencode 서버가 플러그인을 끌 때(`register.ts`의 `stop`)만 reason "quit"으로 부른다. senpi 핸들러 한도 대신 같은
// 1500 ms 예산과 같은 단계 순서를 쓴다.
// 한도가 있는 session_shutdown drain이다(IC-10). senpi는 각 session_shutdown 핸들러에 warn 기준, 핸들러별
// hard timeout, 전체 quit 예산을 둔다. 기본값은 2 s, 10 s, 2 s이다. 모두 사용자가 바꿀 수 있고 0으로 끌 수 있다.
// 그러므로 drain은 자기의 hard 예산을 가진다. 그 예산은 절대 기한이고, 공유 AbortSignal로 모든 단계에 전달한다.
// shutdown은 마지막 transcript delta를 큐에 넣지만 facts를 시작하지 않는다. 프로세스 안의
// 추출기는 이 세션보다 오래 살 수 없다. 남은 작업은 다음 session_start의 reconcile 경로가
// 시작한다.

import type { ComponentLogger } from "./component-logger"

// senpi의 핸들러 한도는 고정 사실이 아니고 설정이다. 설정은 code-yeongyu/senpi
// `packages/coding-agent/src/core/settings-manager.ts`(senpi#3711)의 `sessionShutdownHandlerWarnMs`,
// `sessionShutdownHandlerTimeoutMs`, `sessionShutdownQuitBudgetMs`이다. 기본값은 핸들러 하나에 2 s 경고와
// 10 s hard timeout, 그리고 프로세스가 끝날 때 모든 핸들러에 2 s 전체 대기이다. omo는 자기 한도를 더하지 않는다.
// 아래 drain 예산은 그 기본값에 맞춘 크기이다. `shutdown-drain.test.ts`는 설치된 senpi에서 기본값을 읽는다.
// 그러므로 호스트 릴리스가 기본값을 drain 아래로 낮추면 여기에서 조용히 실패하지 않고 그 테스트가 실패한다.
/**
 * drain의 hard 예산이다. 단위는 밀리초이다. senpi의 기본 핸들러 한도에서 호스트는 이 핸들러가 끝나거나
 * 10 s timeout이 중단할 때까지 기다린다. 전체 shutdown pass는 2 s quit 예산만 받는다. 그러므로 drain은
 * warn 기준과 quit 예산 아래에 있다. drain과 같은 핸들러에서 그 다음의 teardown은 호스트 한도 안에서 끝나고,
 * 한도보다 오래 살 수 없다. 1500 ms는 실제 journal flush에 충분하다. 멈춘 persist가 shutdown을 막지도 않는다.
 * 운영자가 `sessionShutdownHandlerWarnMs`나 `sessionShutdownQuitBudgetMs`를 이 값보다 낮추면 호스트 한도가
 * 먼저 적용된다. 그것은 운영자의 결정이다. drain은 그 한도에서 막히지 않는다.
 */
export const SESSION_SHUTDOWN_DRAIN_BUDGET_MS = 1500

export type ShutdownReason = "quit" | "reload" | "new" | "resume" | "fork"

export interface ShutdownEvaluatorInput {
  readonly reason: ShutdownReason
  readonly sessionId: string
  readonly deadlineAt: number
  readonly signal: AbortSignal
}

/** IC-10 evaluator이다. 등록할 때 추가하고, 등록 순서대로 하나씩 실행한다. */
export type ShutdownEvaluator = (input: ShutdownEvaluatorInput) => Promise<void> | void

export interface ShutdownDrainInput {
  readonly reason: ShutdownReason
  readonly sessionId: string
  readonly deadlineAt: number
  /** 주입할 수 있는 시계이다. fake-clock 기한 테스트가 이것으로 경쟁을 움직인다. */
  readonly now?: () => number
}

export interface ShutdownDrainSteps {
  /** (a) IC-11 journal flush이다. */
  flushJournal(sessionId: string, signal: AbortSignal): Promise<void>
  /** (b) 큐에 넣지 않은 마지막 transcript delta이다. */
  enqueueFinalDelta(sessionId: string, signal: AbortSignal): Promise<void>
  /** (c') debounce한 skills-usage writer이다. */
  flushSkillsUsage(sessionId: string, signal: AbortSignal): Promise<void>
}

export interface ShutdownDrain {
  registerEvaluator(evaluator: ShutdownEvaluator): void
  /**
   * journal flush만 실행한다. shutdown 핸들러에서 drain 전의 await가 예산을 쓰기 전에 가장 먼저 실행한다.
   * flush가 예산 안에서 끝났는지 돌려준다. journal 손실 경보는 직접 내지 않는다. 다음의
   * run(input, { journalFlushed }) 호출이 그 경보를 정확히 한 번 낸다.
   */
  flushJournal(input: ShutdownDrainInput): Promise<boolean>
  /**
   * drain 전의 정리 await 하나이다. drain 단계가 같이 쓰는 같은 기한과 경쟁한다. 작업은 항상 시작한다.
   * 이 작업이 세션이 아직 가진 자원(Kibitzer wake lease, sidecar 디렉터리 owner lock, facts child)을 돌려준다.
   * 그러나 예산을 넘어서 기다리지 않는다. 기한이 지나면 `step: name`으로 drain의 예산 경고를 기록하고 돌아간다.
   * 작업은 분리된 상태로 끝까지 실행한다. 늦은 실패는 처리되지 않은 채로 두지 않고 보고한다.
   * 작업이 예산 안에서 끝났는지 돌려준다.
   */
  raceDetached(input: ShutdownDrainInput, name: string, work: () => Promise<void>): Promise<boolean>
  run(input: ShutdownDrainInput, options?: { readonly journalFlushed?: boolean }): Promise<void>
  /** drain 뒤의 마지막 settle 경쟁이 끝나면 세션의 detached-step 기록을 지운다(#11696). */
  releaseDetached(sessionId: string): void
}

export interface ShutdownDrainOptions {
  readonly steps: ShutdownDrainSteps
  readonly logger?: ComponentLogger
}

/** shutdown 핸들러가 drain에 주는 절대 기한이다. */
export function shutdownDeadlineAt(now: () => number): number {
  return now() + SESSION_SHUTDOWN_DRAIN_BUDGET_MS
}

export function createShutdownDrain(options: ShutdownDrainOptions): ShutdownDrain {
  const evaluators: ShutdownEvaluator[] = []
  /** 예산 안에서 끝난 분리된 단계이다. 세션별로 둔다. 다음 예산 경고가 읽는다. */
  const detachedSteps = new Map<string, string[]>()

  const execute = async (
    input: ShutdownDrainInput,
    settings: { readonly journalFlushed?: boolean; readonly journalOnly?: boolean } = {},
  ): Promise<{ readonly journalCompleted: boolean; readonly completedSteps: readonly string[] }> => {
    const now = input.now ?? Date.now
    const controller = new AbortController()
    const signal = controller.signal
    let budgetWarned = false
    let journalCompleted = settings.journalFlushed === true
    const completedSteps: string[] = settings.journalFlushed ? ["journal-flush"] : []

    const exhaust = (step: string): void => {
      controller.abort()
      if (budgetWarned) return
      budgetWarned = true
      const details = {
        step,
        reason: input.reason,
        sessionId: input.sessionId,
        remainingMs: Math.max(0, input.deadlineAt - now()),
        completedSteps: [...(detachedSteps.get(input.sessionId) ?? []), ...completedSteps],
      }
      if (step === "shutdown-evaluator") {
        options.logger?.info("memory shutdown drain deferred optional work", details)
      } else if (step === "journal-flush") {
        // 시작하지 않았거나 끝나지 않은 journal flush는 미룬 선택 작업이 아니고 조용한 데이터 손실이다.
        // 그러므로 경보 등급이다. 선택 단계가 내는 예산 경고와 다르다.
        if (!settings.journalOnly) options.logger?.error("memory shutdown drain skipped the journal flush", details)
      } else {
        options.logger?.warn("memory shutdown drain hit its budget", details)
      }
    }

    /** 단계 하나를 남은 예산과 경쟁시킨다. 예산이 없어지면 false를 돌려준다. */
    const runStep = async (name: string, work: () => Promise<void>): Promise<boolean> => {
      if (signal.aborted || now() >= input.deadlineAt) {
        exhaust(name)
        return false
      }
      // 오류는 연결할 때 settle한다. 그러므로 버린 단계가 drain이 돌아간 뒤에 처리되지 않은 rejection으로
      // 나타나지 않는다. 경쟁에서 이긴 단계만 보고한다.
      const settled = settleInline(work)
      const outcome = await raceAgainstBudget(settled, Math.max(0, input.deadlineAt - now()))
      if (outcome === BUDGET_EXPIRED) {
        exhaust(name)
        return false
      }
      if (outcome !== undefined) {
        options.logger?.warn("memory shutdown drain step failed", {
          step: name,
          reason: input.reason,
          error: String(outcome),
        })
      }
      completedSteps.push(name)
      return true
    }

    const evaluatorInput: ShutdownEvaluatorInput = {
      reason: input.reason,
      sessionId: input.sessionId,
      deadlineAt: input.deadlineAt,
      signal,
    }

    try {
      if (!settings.journalFlushed) {
        journalCompleted = await runStep("journal-flush", () => options.steps.flushJournal(input.sessionId, signal))
        if (!journalCompleted) return { journalCompleted, completedSteps }
      }
      if (settings.journalOnly) return { journalCompleted, completedSteps }
      if (!(await runStep("facts-enqueue", () => options.steps.enqueueFinalDelta(input.sessionId, signal))))
        return { journalCompleted, completedSteps }
      if (input.reason !== "quit") return { journalCompleted, completedSteps }
      if (!(await runStep("skills-usage-flush", () => options.steps.flushSkillsUsage(input.sessionId, signal))))
        return { journalCompleted, completedSteps }
      for (const evaluator of evaluators) {
        const proceed = await runStep("shutdown-evaluator", async () => {
          await evaluator(evaluatorInput)
        })
        if (!proceed) return { journalCompleted, completedSteps }
      }
      return { journalCompleted, completedSteps }
    } finally {
      // 핸들러가 돌아가고 컴포넌트가 다음에 세션을 놓는다. 예산을 다 썼는지와 관계없이, 이 signal을
      // 아직 가진 것은 새 작업을 시작하면 안 된다.
      controller.abort()
    }
  }

  return {
    registerEvaluator(evaluator: ShutdownEvaluator): void {
      evaluators.push(evaluator)
    },
    flushJournal(input: ShutdownDrainInput): Promise<boolean> {
      return execute(input, { journalOnly: true }).then((outcome) => outcome.journalCompleted)
    },
    async raceDetached(input: ShutdownDrainInput, name: string, work: () => Promise<void>): Promise<boolean> {
      const now = input.now ?? Date.now
      const completedSteps = detachedSteps.get(input.sessionId) ?? []
      detachedSteps.set(input.sessionId, completedSteps)
      const settled = settleInline(work)
      const outcome = await raceAgainstBudget(settled, Math.max(0, input.deadlineAt - now()))
      if (outcome === BUDGET_EXPIRED) {
        // 핸들러는 여기에서 돌아간다. 작업은 계속 실행하므로 작업이 가진 것은 그래도 놓인다.
        void settled.then((error: unknown) => {
          if (error === undefined) return
          options.logger?.warn("memory shutdown drain detached step failed", {
            step: name,
            reason: input.reason,
            sessionId: input.sessionId,
            error: String(error),
          })
        })
        options.logger?.warn("memory shutdown drain hit its budget", {
          step: name,
          reason: input.reason,
          sessionId: input.sessionId,
          remainingMs: Math.max(0, input.deadlineAt - now()),
          completedSteps: [...completedSteps],
        })
        return false
      }
      if (outcome !== undefined) {
        options.logger?.warn("memory shutdown drain step failed", {
          step: name,
          reason: input.reason,
          error: String(outcome),
        })
      }
      completedSteps.push(name)
      return true
    },
    async run(input: ShutdownDrainInput, settings): Promise<void> {
      const { completedSteps } = await execute(input, settings)
      // 핸들러가 drain 다음에 경쟁시키는 settle은 자기 예산 경고에 이 기록을 읽는다. 그러므로 여기에서
      // 기록을 버리지 않고 drain의 끝난 단계를 기록에 더한다(예전의 delete는 다시 만들어지고 지워지지 않는
      // 항목을 남겼고, 나중 경고를 비웠다, #11696). 마지막 settle 경쟁이 끝나면 releaseDetached가 지운다.
      const record = detachedSteps.get(input.sessionId) ?? []
      record.push(...completedSteps)
      detachedSteps.set(input.sessionId, record)
    },
    releaseDetached(sessionId: string): void {
      detachedSteps.delete(sessionId)
    },
  }
}

/** 작업을 시작하고 rejection을 값으로 바꾼다. 그러므로 버린 단계가 처리되지 않은 채로 남지 않는다. */
function settleInline(work: () => Promise<void>): Promise<unknown> {
  return work().then(
    () => undefined,
    (error: unknown) => error,
  )
}

/** settle한 결과(성공이면 `undefined`, 아니면 오류) 또는 `BUDGET_EXPIRED`이다. */
async function raceAgainstBudget(settled: Promise<unknown>, remainingMs: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<typeof BUDGET_EXPIRED>((resolve) => {
    timer = setTimeout(() => resolve(BUDGET_EXPIRED), remainingMs)
  })
  const outcome = await Promise.race([settled, expired])
  if (timer !== undefined) clearTimeout(timer)
  return outcome
}

const BUDGET_EXPIRED = Symbol("shutdown-drain-budget-expired")
