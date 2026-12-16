// omo 원본 omo-senpi `components/memory/kibitzer/sidecar-core.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점: `starting` 필드를 더했다. 이 필드는 슬롯을 받고 자식을 만드는 중인 wake를 가리킨다.
//
// sidecar 하나의 공유 상태이다. `createKibitzerSidecar`가 바인딩된 세션의 수명 동안 잡는 모든 것이 이
// 레코드에 있다. 그래서 수명 주기 모듈(`sidecar-turn`, `sidecar-admission`, `sidecar-recovery`,
// `sidecar-wake`)이 이 레코드를 읽고 진행할 수 있다. 레코드 자체에는 잠금이 없다. 모든 전이는 여전히
// 세션별 뮤텍스 `serialized` 아래에서 실행된다.

import type { RecallCandidate } from "../core/recall/select"
import type { RecallNudge } from "../core/recall/gate"
import type { ChildHandle } from "./child-port"

import {
  createKibitzerEventStream,
  type KibitzerEvent,
  type KibitzerEventDigest,
  type KibitzerEventStream,
} from "./events"
import {
  KIBITZER_RESEED_FRACTION,
  KIBITZER_SIDECAR_MAX_TOKENS,
  KIBITZER_WAKE_DEADLINE_MS,
  KIBITZER_WAKE_TOOL_BUDGET,
  type KibitzerSidecarOptions,
  type KibitzerSidecarState,
  type KibitzerSidecarTimers,
} from "./sidecar-contract"
import type { KibitzerWakeAbort, KibitzerWakeUsage } from "./sidecar-outcome"
import type { KibitzerReseedInput } from "./sidecar-prompt"
import { createWakeToolBudget, type KibitzerSidecarTools, type WakeToolBudget } from "./tools"
import { createAcceptedNudgeCooldown, type AcceptedNudgeCooldown } from "./wake-policy"
import type { KibitzerWakeLease } from "./wake-slot"

/** envelope 하나가 실은 이벤트와 후보이다. 자식이 읽었다고 알려질 때까지 남긴다. */
export interface Payload {
  readonly events: readonly KibitzerEvent[]
  readonly digest?: KibitzerEventDigest
  readonly candidates: readonly RecallCandidate[]
  readonly cursors?: { readonly first: number; readonly last: number }
}

export interface Envelope {
  readonly text: string
  readonly payload: Payload
  readonly steered: boolean
  /** `text`를 실은 사용자 메시지에 대한 자식 자신의 `message_end`로 확인한다. */
  consumed: boolean
}

export interface Child {
  readonly handle: ChildHandle
  readonly generation: number
  readonly tools: KibitzerSidecarTools
  readonly unsubscribe: () => void
  /** 가장 새 assistant 메시지의 `usage.input + usage.cacheRead`이다. 사용량을 보기 전에는 undefined이다. */
  usageTokens: number | undefined
  /** sidecar가 보낸 모든 문자 수이다. char/4 대체 추정에 쓴다. */
  charsSent: number
}

export interface Turn {
  readonly wake: number
  readonly generation: number
  readonly maxItems: number
  /** admission에서, 자식 I/O 전에 정한다. wake의 전체 수명은 여기서부터 잰다. */
  readonly startedAt: number
  /** `startedAt + KIBITZER_WAKE_MAX_TOTAL_MS`이다. steer로 다시 무장해도 마감 시간은 이 상한을 넘지 않는다. */
  readonly totalDeadlineAt: number
  readonly accepted: RecallNudge[]
  readonly budget: WakeToolBudget
  readonly envelopes: Envelope[]
  /** 이 턴이 잡은 머신 전체 lease이다. 돌려준 뒤에는 undefined이다. */
  lease: KibitzerWakeLease | undefined
  /** wake가 lease를 기다린 시간이다. */
  slotWaitMs: number
  candidateCount: number
  toolStarts: number
  toolEnds: number
  abort: KibitzerWakeAbort | undefined
  deadline: unknown
  model: string | undefined
  /** 턴의 assistant 메시지에 걸친 프로바이더 사용량의 합이다. 메시지 하나가 사용량을 보고하기 전에는 undefined이다. */
  usage: KibitzerWakeUsage | undefined
  settled: Promise<void>
}

export interface SidecarCore {
  readonly sessionId: string
  readonly options: KibitzerSidecarOptions
  readonly now: () => number
  readonly random: () => number
  readonly timers: KibitzerSidecarTimers
  readonly toolBudget: number
  readonly wakeDeadlineMs: number
  readonly reseedAtTokens: number
  readonly cooldown: AcceptedNudgeCooldown
  readonly stream: KibitzerEventStream
  state: KibitzerSidecarState
  child: Child | undefined
  activeTurn: Turn | undefined
  wakeSeq: number
  generations: number
  consecutiveFailures: number
  backoffTimer: unknown
  /** 종료 요청이 뮤텍스에 닿기 전, 요청 순간에 정한다. 이 뒤에는 어떤 wake도 시작하지 않는다. */
  closing: boolean
  /** 진행 중인 lease 대기이다. 종료는 그 뒤에 줄을 서지 않고 대기를 중단한다. */
  admission: AbortController | undefined
  /** 슬롯을 받고 자식을 만드는 중인 wake이다. 종료는 직렬 큐를 기다리지 않고 이 wake의 슬롯을 바로 돌려준다. */
  starting: Turn | undefined
  pendingReseed: Omit<KibitzerReseedInput, "maxItems" | "toolBudget"> | undefined
  taskSummary: string | undefined
  /** 어떤 자식도 읽었다고 확인하지 않은 페이로드이다. 다음 envelope이 오래된 것부터 다시 보낸다. */
  carry: Payload[]
  /** nudge 클로저가 호출 시점에 읽는 살아 있는 집합이다. 모든 자식에 같은 객체이다. */
  readonly offered: Set<string>
  readonly surfaced: Set<string>
  readonly offeredAtWake: Map<string, number>
  readonly delivered: Set<string>
  /** 현재 wake의 슬롯이다. 도구는 바인딩의 getter로 이것을 읽는다. */
  accepted: RecallNudge[]
  budget: WakeToolBudget
  /** 세션별 뮤텍스이다. 모든 전이가 이것을 차례대로 지나간다. */
  serialized<T>(task: () => Promise<T>): Promise<T>
  /** 대기 중인 모든 전이가 실행되고 실행 중인 턴이 있으면 그 턴이 끝난 뒤에 resolve된다. */
  whenIdle(): Promise<void>
  warn(message: string, details?: Record<string, unknown>): void
}

export function createSidecarCore(options: KibitzerSidecarOptions): SidecarCore {
  const { sessionId } = options
  const now = options.now ?? Date.now
  const toolBudget = options.toolBudget ?? KIBITZER_WAKE_TOOL_BUDGET
  let chain: Promise<unknown> = Promise.resolve()
  const core: SidecarCore = {
    sessionId,
    options,
    now,
    random: options.random ?? Math.random,
    timers: options.timers ?? RUNTIME_TIMERS,
    toolBudget,
    wakeDeadlineMs: options.wakeDeadlineMs ?? KIBITZER_WAKE_DEADLINE_MS,
    reseedAtTokens: Math.floor((options.sidecarMaxTokens ?? KIBITZER_SIDECAR_MAX_TOKENS) * KIBITZER_RESEED_FRACTION),
    cooldown: createAcceptedNudgeCooldown({ now }),
    stream: createKibitzerEventStream({
      now,
      ...(options.eventCaps === undefined ? {} : { caps: options.eventCaps }),
      ...(options.logger === undefined ? {} : { logger: options.logger }),
    }),
    state: "idle",
    child: undefined,
    activeTurn: undefined,
    wakeSeq: 0,
    generations: 0,
    consecutiveFailures: 0,
    backoffTimer: undefined,
    closing: false,
    admission: undefined,
    starting: undefined,
    pendingReseed: undefined,
    taskSummary: undefined,
    carry: [],
    offered: new Set<string>(),
    surfaced: new Set<string>(),
    offeredAtWake: new Map<string, number>(),
    delivered: new Set<string>(),
    accepted: [],
    budget: createWakeToolBudget(toolBudget),
    serialized<T>(task: () => Promise<T>): Promise<T> {
      const run = chain.then(task, task)
      chain = run.catch(() => undefined)
      return run
    },
    async whenIdle(): Promise<void> {
      for (;;) {
        await chain
        const turn = core.activeTurn
        if (turn === undefined) return
        await turn.settled
      }
    },
    warn(message, details = {}): void {
      options.logger?.warn(message, { sessionId, ...details })
    },
  }
  return core
}

const RUNTIME_TIMERS: KibitzerSidecarTimers = {
  set(callback, ms) {
    const handle = setTimeout(callback, ms)
    handle.unref?.()
    return handle
  },
  clear(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((block) => (isRecord(block) && block.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("")
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
