// senpi omo-senpi components/memory/kibitzer/sidecar.test-support.ts(3be31222a0)를 이식했다.
// 바꾼 점: 호스트 입력 대신 정규화한 사건을 주입한다. 자식은 실행기 경계에서 대체한다.
import type { RecallCandidate } from "../../../src/memory/core/recall/select"
import type { RecallNudge } from "../../../src/memory/core/recall/gate"
import type { ChildHandle } from "../../../src/memory/kibitzer/child-port"
type ChildSessionEvent = unknown
type ChildSessionListener = (event: unknown) => void
import type { RunnerOutcome } from "../../../src/memory/kibitzer/child-port"

import {
  createKibitzerSidecar,
  type KibitzerOfferResult,
  type KibitzerSidecar,
  type KibitzerSidecarChildInput,
  type KibitzerSidecarOptions,
  type KibitzerSidecarTimers,
} from "../../../src/memory/kibitzer/sidecar"
import type { KibitzerWakeOutcome } from "../../../src/memory/kibitzer/sidecar-outcome"
import { createKibitzerSidecarNudgeTool } from "../../../src/memory/kibitzer/tools/nudge"
import type { KibitzerToolResult } from "../../../src/memory/kibitzer/tools/result"
import type { KibitzerWakeAdmission, KibitzerWakeLease, KibitzerWakeSlot } from "../../../src/memory/kibitzer/wake-slot"
import { remainingTestTime } from "../facts/test-deadline.test-support"

export const SESSION_ID = "parent-session-1"

export function candidate(path: string, score = 1): RecallCandidate {
  return { path, description: `about ${path}`, excerpt: `excerpt of ${path}`, score }
}

export function branchOf(length: number): unknown[] {
  return Array.from({ length }, (_, index) => ({
    type: "message",
    id: `entry-${index}`,
    message: { role: "user", content: [{ type: "text", text: `turn ${index}` }] },
  }))
}

export function withinMs<T>(promise: Promise<T>, label: string, ms = remainingTestTime()): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms waiting for ${label}`)), ms)
  })
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer))
}

export interface ManualTimer {
  readonly id: number
  readonly ms: number
}

export interface ManualTimers extends KibitzerSidecarTimers {
  pending(): readonly ManualTimer[]

  fire(id?: number): void
}

export function manualTimers(): ManualTimers {
  const scheduled = new Map<number, { readonly ms: number; readonly callback: () => void }>()
  let next = 1
  return {
    set(callback, ms) {
      const id = next
      next += 1
      scheduled.set(id, { ms, callback })
      return id
    },
    clear(handle) {
      if (typeof handle === "number") scheduled.delete(handle)
    },
    pending: () => [...scheduled.entries()].map(([id, entry]) => ({ id, ms: entry.ms })),
    fire(id) {
      const target = id ?? [...scheduled.keys()].sort((left, right) => left - right)[0]
      if (target === undefined) throw new Error("no timer is pending")
      const entry = scheduled.get(target)
      if (entry === undefined) throw new Error(`no timer ${target} is pending`)
      scheduled.delete(target)
      entry.callback()
    },
  }
}

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

export interface FakeChild {
  readonly handle: ChildHandle
  readonly input: KibitzerSidecarChildInput
  readonly steers: readonly string[]
  readonly followUps: readonly string[]
  readonly queuedFollowUps: readonly string[]
  readonly turns: number
  readonly aborts: number
  readonly disposed: boolean
  readonly turnActive: boolean
  emit(event: ChildSessionEvent): void

  settle(outcome: RunnerOutcome): void

  consume(text: string): void

  tool(name: string, params: Record<string, unknown>): Promise<KibitzerToolResult>
  nudge(path: string, hint: string): Promise<KibitzerToolResult>
}

export function fakeChild(
  input: KibitzerSidecarChildInput,
  sessionId = `kibitzer-child-${input.generation}`,
): FakeChild {
  const steers: string[] = []
  const followUps: string[] = []
  const queuedFollowUps: string[] = []
  const listeners = new Set<ChildSessionListener>()
  const counters = { turns: 1, aborts: 0, calls: 0 }
  let disposed = false
  let turnActive = true
  let running = deferred<RunnerOutcome>()

  function settle(outcome: RunnerOutcome): void {
    if (!turnActive) throw new Error("no turn is running")
    turnActive = false
    running.resolve(outcome)
  }

  function emit(event: ChildSessionEvent): void {
    for (const listener of listeners) listener(event)
  }

  const handle: ChildHandle = {
    sessionId,
    async steer(text) {
      steers.push(text)
    },
    async followUp(text) {
      if (turnActive) {
        queuedFollowUps.push(text)
        return
      }
      followUps.push(text)
      counters.turns += 1
      turnActive = true
      running = deferred<RunnerOutcome>()
    },
    async abort() {
      counters.aborts += 1
      if (turnActive) settle({ status: "cancelled" })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    waitForIdle: () => running.promise,
    lastAssistantText: () => undefined,
    dispose() {
      disposed = true
    },
  }

  async function tool(name: string, params: Record<string, unknown>): Promise<KibitzerToolResult> {
    const definition = input.tools.find((entry) => entry.name === name)
    if (definition === undefined) throw new Error(`the child has no tool named ${name}`)
    counters.calls += 1
    const toolCallId = `call-${counters.calls}`
    emit({ type: "tool_execution_start", ...({ toolCallId, toolName: name, args: params } as Record<string, unknown>) })
    const result = await definition.execute(toolCallId, params as never)
    emit({
      type: "tool_execution_end",
      ...({ toolCallId, toolName: name, isError: result.isError === true } as Record<string, unknown>),
    })
    return result
  }

  return {
    handle,
    input,
    steers,
    followUps,
    queuedFollowUps,
    get turns() {
      return counters.turns
    },
    get aborts() {
      return counters.aborts
    },
    get disposed() {
      return disposed
    },
    get turnActive() {
      return turnActive
    },
    emit,
    settle,
    consume(text) {
      emit({ type: "message_end", message: { role: "user", content: [{ type: "text", text }] } })
    },
    tool,
    nudge: (path, hint) => tool("nudge", { path, hint }),
  }
}

export interface FakeWakeSlot extends KibitzerWakeSlot {
  busy: boolean
  parked: boolean
  readonly attempts: number
  readonly acquisitions: number
  readonly releases: number

  held(): number

  admit(): void
}

export function fakeWakeSlot(maxConcurrent = 2): FakeWakeSlot {
  const counters = { attempts: 0, acquisitions: 0, releases: 0, held: 0 }
  const parkedWaiters: Array<() => void> = []

  function lease(): KibitzerWakeLease {
    counters.acquisitions += 1
    counters.held += 1
    let released = false
    return {
      slot: ((counters.acquisitions - 1) % maxConcurrent) + 1,
      async release() {
        if (released) return false
        released = true
        counters.releases += 1
        counters.held -= 1
        return true
      },
    }
  }

  const slot: FakeWakeSlot = {
    maxConcurrent,
    busy: false,
    parked: false,
    get attempts() {
      return counters.attempts
    },
    get acquisitions() {
      return counters.acquisitions
    },
    get releases() {
      return counters.releases
    },
    held: () => counters.held,
    admit() {
      for (const waiter of parkedWaiters.splice(0)) waiter()
    },
    async acquire(signal): Promise<KibitzerWakeAdmission> {
      counters.attempts += 1
      if (signal?.aborted) return { status: "aborted" }
      if (slot.busy) return { status: "busy", waitedMs: 0 }
      if (slot.parked) {
        const admitted = await new Promise<boolean>((resolve) => {
          const onAbort = (): void => resolve(false)
          signal?.addEventListener("abort", onAbort, { once: true })
          parkedWaiters.push(() => {
            signal?.removeEventListener("abort", onAbort)
            resolve(true)
          })
        })
        if (!admitted) return { status: "aborted" }
      }
      return { status: "acquired", lease: lease(), waitedMs: 0 }
    },
  }
  return slot
}

export interface SidecarHarness {
  readonly sidecar: KibitzerSidecar
  readonly slot: FakeWakeSlot
  readonly children: readonly FakeChild[]
  readonly delivered: readonly (readonly RecallNudge[])[]
  readonly outcomes: readonly KibitzerWakeOutcome[]
  readonly surfaced: Set<string>
  readonly timers: ManualTimers
  readonly clock: { now: number }

  offer(candidates: readonly RecallCandidate[], maxItems?: number): Promise<KibitzerOfferResult>

  nextWake(): Promise<KibitzerWakeOutcome>

  nextChild(): Promise<FakeChild>

  toolCall(cursor: number, tool?: string, input?: Record<string, unknown>): void

  prompt(cursor: number, text: string): void
}

export function sidecarHarness(overrides: Partial<KibitzerSidecarOptions> = {}): SidecarHarness {
  const slot = overrides.wakeSlot === undefined ? fakeWakeSlot() : asFakeWakeSlot(overrides.wakeSlot)
  const children: FakeChild[] = []
  const delivered: RecallNudge[][] = []
  const outcomes: KibitzerWakeOutcome[] = []
  const surfaced = new Set<string>()
  const timers = manualTimers()
  const clock = { now: 1_000_000 }
  const wakeWaiters: Array<(outcome: KibitzerWakeOutcome) => void> = []
  const childWaiters: Array<(child: FakeChild) => void> = []
  const sidecar = createKibitzerSidecar({
    sessionId: SESSION_ID,
    startChild: async (input) => {
      const child = fakeChild(input)
      children.push(child)
      for (const waiter of childWaiters.splice(0)) waiter(child)
      return child.handle
    },
    createTools: (binding) => ({
      tools: [createKibitzerSidecarNudgeTool({ ...binding.nudge, searched: new Set(), budget: binding.budget })],
      searchedPaths: new Set(),
    }),
    deliver: async (nudges) => {
      delivered.push([...nudges])
      for (const nudge of nudges) surfaced.add(nudge.path)
    },
    onWake: (outcome) => {
      outcomes.push(outcome)
      for (const waiter of wakeWaiters.splice(0)) waiter(outcome)
    },
    wakeSlot: slot,
    timers,
    now: () => clock.now,
    random: () => 0.5,
    ...overrides,
  })
  return {
    sidecar,
    slot,
    children,
    delivered,
    outcomes,
    surfaced,
    timers,
    clock,
    offer: (candidates, maxItems = 2) => sidecar.offer({ candidates, surfaced: new Set(surfaced), maxItems }),
    nextWake: () =>
      withinMs(new Promise<KibitzerWakeOutcome>((resolve) => wakeWaiters.push(resolve)), "the next wake outcome"),
    nextChild: () => withinMs(new Promise<FakeChild>((resolve) => childWaiters.push(resolve)), "the next child"),
    toolCall(cursor, tool = "read", input = { path: `src/file-${cursor}.ts` }) {
      sidecar.events.onToolCall({ toolName: tool, toolCallId: `parent-call-${cursor}`, input }, branchOf(cursor))
    },
    prompt(cursor, text) {
      sidecar.events.onPrompt({ type: "before_agent_start", prompt: text }, branchOf(cursor))
    },
  }
}

function asFakeWakeSlot(slot: KibitzerWakeSlot): FakeWakeSlot {
  if (!("held" in slot && "admit" in slot)) throw new Error("sidecarHarness only accepts a fakeWakeSlot() as wakeSlot")
  return slot as FakeWakeSlot
}
