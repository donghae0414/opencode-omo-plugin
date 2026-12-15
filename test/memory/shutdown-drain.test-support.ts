// omo 원본 omo-senpi `components/memory/shutdown-drain.test.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점: 같은 기록 헬퍼를 drain 단계 테스트와 detached 단계 테스트가 쓴다.
import type { ComponentLogger } from "../../src/memory/component-logger"
import type { ShutdownDrainSteps } from "../../src/memory/shutdown-drain"

export const SESSION = "session-drain"

export type LogCall = { message: string; details: unknown }

export function recordingLogger(): {
  logger: ComponentLogger
  warnings: string[]
  infos: LogCall[]
  warningCalls: LogCall[]
  errorCalls: LogCall[]
} {
  const warnings: string[] = []
  const infos: LogCall[] = []
  const warningCalls: LogCall[] = []
  const errorCalls: LogCall[] = []
  return {
    warnings,
    infos,
    warningCalls,
    errorCalls,
    logger: {
      info: (message, details) => {
        infos.push({ message, details })
      },
      warn: (message, details) => {
        warnings.push(message)
        warningCalls.push({ message, details })
      },
      error: (message, details) => {
        errorCalls.push({ message, details })
      },
    },
  }
}

export function recordingSteps(order: string[], overrides: Partial<ShutdownDrainSteps> = {}): ShutdownDrainSteps {
  return {
    flushJournal: async () => {
      order.push("a")
    },
    enqueueFinalDelta: async () => {
      order.push("b")
    },
    flushSkillsUsage: async () => {
      order.push("c-prime")
    },
    ...overrides,
  }
}

// 테스트 시계가 닿지 않는 기한이다.
export function openBudget(now: number): number {
  return now + 1_000_000
}

