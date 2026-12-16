// senpi omo-senpi components/memory/kibitzer/sidecar-core.ts(3be31222a0)를 이식했다.
// 바꾼 점: 세션별 직렬 처리 큐에서 opencode 자식 핸들을 관리한다.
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

  consumed: boolean
}

export interface Child {
  readonly handle: ChildHandle
  readonly generation: number
  readonly tools: KibitzerSidecarTools
  readonly unsubscribe: () => void

  usageTokens: number | undefined

  charsSent: number
}

export interface Turn {
  readonly wake: number
  readonly generation: number
  readonly maxItems: number

  readonly startedAt: number

  readonly totalDeadlineAt: number
  readonly accepted: RecallNudge[]
  readonly budget: WakeToolBudget
  readonly envelopes: Envelope[]

  lease: KibitzerWakeLease | undefined

  slotWaitMs: number
  candidateCount: number
  toolStarts: number
  toolEnds: number
  abort: KibitzerWakeAbort | undefined
  deadline: unknown
  model: string | undefined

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

  closing: boolean

  admission: AbortController | undefined
  /** 슬롯을 받고 자식을 만드는 중인 wake이다. 종료는 직렬 큐를 기다리지 않고 이 wake의 슬롯을 바로 돌려준다. */
  starting: Turn | undefined
  pendingReseed: Omit<KibitzerReseedInput, "maxItems" | "toolBudget"> | undefined
  taskSummary: string | undefined

  carry: Payload[]

  readonly offered: Set<string>
  readonly surfaced: Set<string>
  readonly offeredAtWake: Map<string, number>
  readonly delivered: Set<string>

  accepted: RecallNudge[]
  budget: WakeToolBudget

  serialized<T>(task: () => Promise<T>): Promise<T>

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
