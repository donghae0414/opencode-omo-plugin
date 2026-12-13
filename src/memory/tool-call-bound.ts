// senpi omo-senpi `components/memory/tool-call-bound.ts`(oh-my-openagent ceec5ecc4b)를 옮겼다. 코드는 같고 주석만 한국어로 썼다.
import type { MemoryWriteStage } from "./core/tools/commit-write"

/**
 * memory 쓰기 호출 하나의 전체 시간 제한이다. git 단계마다 이미 제한이 있다(커밋은 120초). 그래서 이 제한은 git 아래의 작업이 끝나지
 * 않을 때(예: 멈춘 마운트의 파일시스템 호출)만 동작한다.
 */
export const MEMORY_CALL_TIMEOUT_MS = 180_000

export type MemoryCallStage = "prepare" | MemoryWriteStage | "report"

const STAGE_TEXT: Record<MemoryCallStage, string> = {
  prepare: "preparing the memory repository",
  lock: "waiting for the memory writer lock",
  check: "checking the memory repository state",
  apply: "editing the memory file",
  commit: "committing to git",
  report: "reporting the write",
}

/**
 * 호출이 시간 초과나 취소로 답하면, 호출자가 그 답을 받기 전에 `stopped`가 true가 된다. senpi는 이 값으로 늦게 끝난 쓰기의
 * onCommit과 write notice를 건너뛴다. 이 포트에는 그 두 가지가 없어서 `src/memory/tool.ts`는 이 값을 읽지 않는다.
 */
export interface MemoryCallState {
  readonly stopped: boolean
}

const LATE_WRITE_NOTE =
  "If the write finishes later it still commits, so check the memory repository's git log before retrying."

export type BoundedCall<T> =
  | { readonly kind: "settled"; readonly value: T }
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "stopped"; readonly message: string }

/**
 * `signal`이 이미 취소되지 않았으면 `start`를 시작하고, 작업이 끝나거나 `signal`이 취소되거나 `timeoutMs`가 지날 때까지 기다린다.
 * 멈춘 작업은 백그라운드에서 계속 실행된다(쓰기는 중간에 되돌릴 수 없다). 그 결과는 버린다.
 */
export async function boundMemoryCall<T>(
  start: (state: MemoryCallState) => Promise<T>,
  options: {
    readonly command: string
    readonly stage: () => MemoryCallStage
    readonly timeoutMs: number
    readonly signal?: AbortSignal
  },
): Promise<BoundedCall<T>> {
  const { command, stage, timeoutMs, signal } = options
  if (signal?.aborted === true) return { kind: "stopped", message: cancelledMessage(command, stage()) }
  const state = { stopped: false }
  const work = start(state)
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const stopped = new Promise<BoundedCall<T>>((resolve) => {
    const stop = (message: string) => {
      state.stopped = true
      resolve({ kind: "stopped", message })
    }
    timer = setTimeout(
      () =>
        stop(
          `memory: ${command} did not finish within ${formatSeconds(timeoutMs)} (stopped while ${STAGE_TEXT[stage()]}). ${LATE_WRITE_NOTE}`,
        ),
      timeoutMs,
    )
    onAbort = () => stop(cancelledMessage(command, stage()))
    signal?.addEventListener("abort", onAbort, { once: true })
  })
  try {
    const outcome = await Promise.race([
      work.then(
        (value): BoundedCall<T> => ({ kind: "settled", value }),
        (error: unknown): BoundedCall<T> => ({ kind: "failed", error }),
      ),
      stopped,
    ])
    if (outcome.kind === "stopped") work.catch(() => {})
    return outcome
  } finally {
    clearTimeout(timer)
    if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort)
  }
}

function cancelledMessage(command: string, stage: MemoryCallStage): string {
  return `memory: ${command} was cancelled while ${STAGE_TEXT[stage]}. ${LATE_WRITE_NOTE}`
}

function formatSeconds(ms: number): string {
  return `${Math.round(ms / 100) / 10}s`
}
