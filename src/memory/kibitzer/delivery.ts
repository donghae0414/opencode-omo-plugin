// senpi omo-senpi components/memory/kibitzer/delivery.ts(3be31222a0)를 이식했다.
// 바꾼 점: 주 요청이 열릴 때만 숨은 문맥을 붙인다. 대기 중인 힌트만으로 세션을 깨우지 않는다.
// omo는 받을 때 ledger를 먼저 표시한다. steer 전송 뒤에 파일을 갱신하고 prompt에서는 조합 전에 take로 지운다.
// ledger와 파일 삭제는 모두 공급자 수신 확인이 아니다. 이식판도 provider 응답을 기다리지 않는다.
import { renderNudgeBlock } from "../core/recall/render"
import type { RecallLedger } from "../core/recall/ledger"
import type { RecallNudge, PendingNudges } from "../core/recall/gate"
import type { ComponentLogger } from "../component-logger"
import type { Plugin } from "@opencode/plugin"
import type { SessionPrompt, SessionContext } from "@opencode/plugin/promise/session"
import type { RecallDrain } from "../recall-drain"
import type { MemoryIdentityContext } from "../context"
import { GATE_SURFACE_HASH } from "../recall-drain"
import { NUDGED_ENTRY_TYPE, type KibitzerNudgedRecord } from "./notice"
import { RECALL_CUSTOM_TYPE } from "../recall-session-read"

export interface KibitzerDeliveryOptions {
  readonly ledgerFor: (context: MemoryIdentityContext) => RecallLedger
  readonly pendingFor: (context: MemoryIdentityContext) => Pick<PendingNudges, "write" | "delete" | "take">
  readonly coordinator?: {
    enqueue(entry: { key: string; source: string; passive: true; customType: string; content: string; details: { path: string }; onFlushed(): void }): void
    remove(key: string): boolean
  }
  readonly sendMessage?: (
    message: { readonly customType: string; readonly content: string; readonly display: false },
    options: { readonly deliverAs: "steer" },
  ) => unknown
  readonly appendEntry: (customType: string, data: unknown) => void
  readonly resolveSource?: (sessionId: string, path: string) => string | undefined
  readonly logger?: ComponentLogger
}

export interface KibitzerDelivery {
  prompt(event: Pick<SessionPrompt, "sessionID" | "metadata">, context: MemoryIdentityContext): Promise<void>
  context(event: Pick<SessionContext, "sessionID" | "messages">, drain: RecallDrain, storage: SteerStorage): Promise<RequestRecall>
  forgetSteers(sessionId: string, storage: SteerStorage): Promise<void>
  via(sessionId: string): "prompt" | "steer" | "wake"
  markRunning(sessionId: string): void
  markSettled(sessionId: string): void
  markToolStarted(sessionId: string, toolCallId: string): void
  markToolFinished(sessionId: string, toolCallId: string): void
  markTurnEnded(sessionId: string): void
  accept(sessionId: string, context: MemoryIdentityContext, nudges: readonly RecallNudge[]): Promise<void>
  onToolResult(sessionId: string, context: MemoryIdentityContext, eventCtx: unknown): Promise<void>
  drainForPrompt(sessionId: string, context: MemoryIdentityContext): RecallNudge[]
  onCompactionAccepted(sessionId: string, context: MemoryIdentityContext): Promise<void>
  onSessionShutdown(sessionId: string): void
  markDelivered(
    sessionId: string,
    context: MemoryIdentityContext,
    paths: readonly string[],
    via: "steer" | "wake" | "prompt",
  ): Promise<void>
}

type RequestMessage = SessionContext["messages"][number]
export interface RequestRecall {
  /** 도구 경계와 요청 경계에서 꺼낸 블록이다. 기준 메시지 바로 뒤에 넣는다. */
  readonly blocks: ReadonlyMap<RequestMessage, readonly string[]>
  /** 입력 블록을 넣지 않을 사용자 메시지이다. 그 입력이 시작할 때 블록의 힌트가 이미 대기열에 없었다. */
  readonly withheld: ReadonlySet<RequestMessage>
}
/** 접수 때 엿본 힌트의 경로이다. 그 입력의 첫 주 요청에서 대기열에서 꺼내 확정한다. */
export const RECALL_PATHS_KEY = "omo-kibitzer:recall-paths"
type SteerStorage = Pick<Plugin.Context["storage"], "get" | "set" | "remove">
type Steer = { readonly anchor: string; readonly text: string }

const steerKey = (sessionId: string) => `recall-steer:${sessionId}`
const inputKey = (sessionId: string) => `recall-input:${sessionId}`
type InputDecision = "taken" | "withheld"

function pathsOf(message: RequestMessage): readonly string[] | undefined {
  const paths = message.metadata?.[RECALL_PATHS_KEY]
  return Array.isArray(paths) && paths.every((path) => typeof path === "string") ? paths : undefined
}

/** 이번 요청으로 시작한 입력이다. 마지막 사용자 외 메시지 뒤의 사용자 메시지들이다. */
function startingInputs(messages: readonly RequestMessage[]): RequestMessage[] {
  const tail: RequestMessage[] = []
  for (let index = messages.length - 1; index >= 0 && messages[index]!.role === "user"; index--) tail.unshift(messages[index]!)
  return tail
}

function isSteer(value: unknown): value is Steer {
  return value !== null && typeof value === "object" && "anchor" in value && typeof value.anchor === "string" &&
    "text" in value && typeof value.text === "string"
}

/** 요청 메시지 ID마다 그 뒤에 숨은 문맥을 넣을 메시지이다. kibitzer 자식의 steer도 같은 규칙으로 넣는다. */
export function steerAnchors(messages: readonly RequestMessage[]): Map<string, RequestMessage> {
  const anchors = new Map<string, RequestMessage>()
  let assistant: string | undefined
  for (const message of messages) {
    if (message.id !== undefined) anchors.set(message.id, message)
    // 도구 결과는 따로 보이지만 ID가 없다. 마지막 결과 뒤에 넣고, 저장할 때는 결과를 가진 assistant ID를 쓴다.
    if (message.role === "tool" && assistant !== undefined) anchors.set(assistant, message)
    else assistant = message.role === "assistant" ? message.id : undefined
  }
  return anchors
}

interface DeliveryState {
  readonly nudges: Map<string, RecallNudge>
  readonly coordinatorKeys: Set<string>
  steering: boolean
}

export function createKibitzerDelivery(options: KibitzerDeliveryOptions): KibitzerDelivery {
  const tails = new Map<string, Promise<void>>()
  const ready = new Set<string>()
  const channel = new Map<string, "prompt" | "steer" | "wake">()
  function ordered<T>(id: string, action: () => Promise<T>): Promise<T> {
    const result = (tails.get(id) ?? Promise.resolve()).then(action)
    const tail = result.then(() => {}, () => {}).finally(() => { if (tails.get(id) === tail) tails.delete(id) })
    tails.set(id, tail)
    return result
  }
  const sessions = new Map<string, DeliveryState>()
  const runningSessions = new Set<string>()
  // 이 인스턴스가 디스크의 대기 힌트를 읽어 합친 세션이다. 재시작 뒤의 첫 쓰기가 이전 힌트를 덮어쓰지 않게 한다.
  const loaded = new Set<string>()

  async function load(sessionId: string, context: MemoryIdentityContext): Promise<DeliveryState> {
    const state = stateFor(sessionId)
    if (loaded.has(sessionId)) return state
    loaded.add(sessionId)
    const pending = options.pendingFor(context)
    const stored = await pending.take(sessionId)
    for (const nudge of stored) if (!state.nudges.has(nudge.path)) state.nudges.set(nudge.path, nudge)
    if (state.nudges.size > 0) await pending.write(sessionId, [...state.nudges.values()])
    return state
  }

  const toolsInFlight = new Map<string, Set<string>>()

  function stateFor(sessionId: string): DeliveryState {
    const existing = sessions.get(sessionId)
    if (existing !== undefined) return existing
    const created: DeliveryState = { nudges: new Map(), coordinatorKeys: new Set(), steering: false }
    sessions.set(sessionId, created)
    return created
  }

  function removeCoordinatorEntries(state: DeliveryState): void {
    if (options.coordinator === undefined) return
    for (const key of state.coordinatorKeys) options.coordinator.remove(key)
    state.coordinatorKeys.clear()
  }

  async function accept(
    sessionId: string,
    context: MemoryIdentityContext,
    nudges: readonly RecallNudge[],
  ): Promise<void> {
    try {
      await options.ledgerFor(context).markSurfaced(
        sessionId,
        nudges.map((nudge) => ({ path: nudge.path, hash: GATE_SURFACE_HASH })),
      )
    } catch (error) {
      warn("omo-senpi kibitzer delivery ledger mark skipped", { sessionId, error })
    }

    let state: DeliveryState
    try {
      state = await load(sessionId, context)
    } catch (error) {
      warn("omo-senpi kibitzer pending merge skipped", { sessionId, error })
      state = stateFor(sessionId)
    }
    for (const accepted of nudges) {
      const source = options.resolveSource?.(sessionId, accepted.path)
      const nudge: RecallNudge = source === undefined ? accepted : { ...accepted, source }
      state.nudges.set(nudge.path, nudge)
      if (options.coordinator === undefined) continue
      const key = `kibitzer:${nudge.path}`
      try {
        options.coordinator.enqueue({
          key,
          source: "kibitzer",
          passive: true,
          customType: NUDGED_ENTRY_TYPE,
          content: renderNudgeBlock(nudge),
          details: { path: nudge.path },
          onFlushed: () => {
            void markDelivered(sessionId, context, [nudge.path], "wake")
          },
        })
        state.coordinatorKeys.add(key)
      } catch (error) {
        warn("omo-senpi kibitzer coordinator enqueue skipped", { sessionId, path: nudge.path, error })
      }
    }

    try {
      await writePending(sessionId, context, state)
    } catch (error) {
      warn("omo-senpi kibitzer pending write skipped", { sessionId, error })
    }
    if (
      runningSessions.has(sessionId) &&
      (toolsInFlight.get(sessionId)?.size ?? 0) > 0 &&
      !state.steering &&
      state.nudges.size > 0
    ) {
      await steer(sessionId, context, state)
    }
  }

  async function onToolResult(sessionId: string, context: MemoryIdentityContext, eventCtx: unknown): Promise<void> {
    const state = sessions.get(sessionId)
    if (state === undefined || state.nudges.size === 0 || state.steering) return
    if (!isRecord(eventCtx) || typeof eventCtx.hasPendingMessages !== "function") return
    if (Reflect.apply(eventCtx.hasPendingMessages, eventCtx, []) !== false) return
    if (typeof eventCtx.isIdle === "function" && Reflect.apply(eventCtx.isIdle, eventCtx, []) === true) return
    await steer(sessionId, context, state)
  }

  async function steer(sessionId: string, context: MemoryIdentityContext, state: DeliveryState): Promise<void> {
    if (!options.sendMessage) {
      ready.add(sessionId)
      return
    }
    state.steering = true
    try {
      const nudges = [...state.nudges.values()]
      await Promise.resolve(
        options.sendMessage(
          { customType: RECALL_CUSTOM_TYPE, content: nudges.map(renderNudgeBlock).join("\n"), display: false },
          { deliverAs: "steer" },
        ),
      )
      await markDelivered(
        sessionId,
        context,
        nudges.map((nudge) => nudge.path),
        "steer",
      )
    } catch (error: unknown) {
      warn("omo-senpi kibitzer steer delivery failed", {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      state.steering = false
    }
  }

  function drainForPrompt(sessionId: string, _context: MemoryIdentityContext): RecallNudge[] {
    const state = sessions.get(sessionId)
    if (state === undefined) return []
    const nudges = [...state.nudges.values()]
    state.nudges.clear()
    removeCoordinatorEntries(state)
    sessions.delete(sessionId)
    return nudges
  }

  async function onCompactionAccepted(sessionId: string, context: MemoryIdentityContext): Promise<void> {
    channel.delete(sessionId)
    ready.delete(sessionId)
    runningSessions.delete(sessionId)
    toolsInFlight.delete(sessionId)
    const state = sessions.get(sessionId)
    if (state !== undefined) {
      state.nudges.clear()
      removeCoordinatorEntries(state)
      sessions.delete(sessionId)
    }
    try {
      await options.pendingFor(context).delete(sessionId)
    } catch (error) {
      warn("omo-senpi kibitzer pending delete skipped", { sessionId, error })
    }
  }

  function onSessionShutdown(sessionId: string): void {
    loaded.delete(sessionId)
    channel.delete(sessionId)
    ready.delete(sessionId)
    runningSessions.delete(sessionId)
    toolsInFlight.delete(sessionId)
    const state = sessions.get(sessionId)
    if (state === undefined) return
    state.nudges.clear()
    removeCoordinatorEntries(state)
    sessions.delete(sessionId)
  }

  async function markDelivered(
    sessionId: string,
    context: MemoryIdentityContext,
    paths: readonly string[],
    via: "steer" | "wake" | "prompt",
  ): Promise<void> {
    const state = sessions.get(sessionId)
    if (state === undefined) return
    const delivered: RecallNudge[] = []
    for (const path of paths) {
      const nudge = state.nudges.get(path)
      if (nudge === undefined) continue
      delivered.push(nudge)
      state.nudges.delete(path)
      state.coordinatorKeys.delete(`kibitzer:${path}`)
      options.coordinator?.remove(`kibitzer:${path}`)
    }
    if (delivered.length === 0) return
    try {
      await writePending(sessionId, context, state)
    } catch (error) {
      warn("omo-senpi kibitzer pending rewrite skipped", { sessionId, error })
    }
    try {
      options.appendEntry(NUDGED_ENTRY_TYPE, { version: 1, nudges: delivered, via } satisfies KibitzerNudgedRecord)
    } catch (error) {
      warn("omo-senpi kibitzer nudged entry skipped", { sessionId, error })
    }
    if (state.nudges.size === 0) sessions.delete(sessionId)
  }

  async function writePending(sessionId: string, context: MemoryIdentityContext, state: DeliveryState): Promise<void> {
    const pending = options.pendingFor(context)
    if (state.nudges.size === 0) {
      await pending.delete(sessionId)
      return
    }
    await pending.write(sessionId, [...state.nudges.values()])
  }

  function warn(message: string, details: unknown): void {
    options.logger?.warn(message, details)
  }

  return {
    // 직접 전송 경로는 전송 중에도 다음 판정을 받는다. opencode는 파일과 문맥의 교체만 직렬화한다.
    accept: options.sendMessage ? accept : (id, context, nudges) => ordered(id, () => accept(id, context, nudges)),
    via: (id) => channel.get(id) ?? "prompt",
    // 접수 준비 훅이다. 입력이 시작할지 아직 모르므로 대기 힌트를 엿보기만 하고 지우지 않는다(ledger도 쓰지 않는다).
    // 블록은 사용자 메시지 metadata에 남아 fork가 같이 복사한다. 그 입력의 첫 주 요청이 대기열에서 꺼내 확정한다.
    prompt: (event, context) => ordered(event.sessionID, async () => {
      const nudges = [...(await load(event.sessionID, context)).nudges.values()]
      if (nudges.length === 0) return
      event.metadata = {
        ...event.metadata,
        [RECALL_CUSTOM_TYPE]: nudges.map(renderNudgeBlock).join("\n"),
        [RECALL_PATHS_KEY]: nudges.map((nudge) => nudge.path),
      }
    }),
    context: (event, drain, storage) => ordered(event.sessionID, async () => {
      const id = event.sessionID
      const anchors = steerAnchors(event.messages)
      const key = steerKey(id)
      const stored = await storage.get(key).then(
        (value) => Array.isArray(value) ? value.filter(isSteer) : [],
        (error: unknown) => { warn("omo-senpi kibitzer steer storage read skipped", { sessionId: id, error }); return undefined },
      )
      const steers = (stored ?? []).filter(({ anchor }) => anchors.has(anchor))
      const recorded = await storage.get(inputKey(id)).then(
        (value) => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, InputDecision> : {}),
        (error: unknown) => { warn("omo-senpi kibitzer input storage read skipped", { sessionId: id, error }); return undefined },
      )
      const decisions: Record<string, InputDecision> = {}
      for (const [message, decision] of Object.entries(recorded ?? {})) if (anchors.has(message)) decisions[message] = decision
      const starting = recorded === undefined ? [] : startingInputs(event.messages).filter((message) =>
        message.id !== undefined && pathsOf(message) !== undefined && decisions[message.id] === undefined)
      const anchor = [...anchors.keys()].at(-1)
      if (anchor !== undefined) {
        const steered = ready.delete(id)
        channel.set(id, starting.length > 0 ? "prompt" : steered ? "steer" : "wake")
        let rest = await drain.prompt({ sessionID: id })
        // 접수 때 엿본 힌트가 아직 대기 중이면 그 입력이 꺼낸다. 없으면(압축 폐기, 앞 입력이 이미 꺼냄) 블록을 넣지 않는다.
        for (const message of starting) {
          const paths = new Set(pathsOf(message))
          decisions[message.id!] = rest.some((nudge) => paths.has(nudge.path)) ? "taken" : "withheld"
          rest = rest.filter((nudge) => !paths.has(nudge.path))
        }
        const text = rest.map(renderNudgeBlock).join("\n")
        if (text !== "" && !steers.some((steer) => steer.anchor === anchor && steer.text === text)) {
          steers.push({ anchor, text })
        }
      }
      if (recorded !== undefined && JSON.stringify(decisions) !== JSON.stringify(recorded)) {
        try {
          if (Object.keys(decisions).length === 0) await storage.remove(inputKey(id))
          else await storage.set(inputKey(id), decisions)
        } catch (error) {
          warn("omo-senpi kibitzer input storage write skipped", { sessionId: id, error })
        }
      }
      if (stored !== undefined && (steers.length !== stored.length || steers.some((steer, index) => steer !== stored[index]))) {
        try {
          if (steers.length === 0) await storage.remove(key)
          else await storage.set(key, steers)
        } catch (error) {
          warn("omo-senpi kibitzer steer storage write skipped", { sessionId: id, error })
        }
      }
      const blocks = new Map<RequestMessage, string[]>()
      for (const steer of steers) {
        const message = anchors.get(steer.anchor)!
        blocks.set(message, [...blocks.get(message) ?? [], steer.text])
      }
      const withheld = new Set(event.messages.filter((message) => message.id !== undefined && decisions[message.id] === "withheld"))
      return { blocks, withheld }
    }),
    forgetSteers: (id, storage) => ordered(id, async () => {
      await storage.remove(steerKey(id))
      await storage.remove(inputKey(id))
    }),
    onToolResult,
    drainForPrompt,
    onCompactionAccepted: (id, context) => ordered(id, () => onCompactionAccepted(id, context)),
    onSessionShutdown,
    markDelivered,
    markRunning(sessionId): void {
      runningSessions.add(sessionId)
      toolsInFlight.delete(sessionId)
    },
    markSettled(sessionId): void {
      ready.delete(sessionId)
      channel.delete(sessionId)
      runningSessions.delete(sessionId)
      toolsInFlight.delete(sessionId)
    },
    markToolStarted(sessionId, toolCallId): void {
      const calls = toolsInFlight.get(sessionId) ?? new Set<string>()
      calls.add(toolCallId)
      toolsInFlight.set(sessionId, calls)
    },
    markToolFinished(sessionId, toolCallId): void {
      const calls = toolsInFlight.get(sessionId)
      if (calls === undefined) return
      calls.delete(toolCallId)
      if (calls.size === 0) toolsInFlight.delete(sessionId)
    },

    markTurnEnded(sessionId): void {
      toolsInFlight.delete(sessionId)
    },
  }
}

function isRecord(value: unknown): value is Record<string, (...args: never[]) => unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
