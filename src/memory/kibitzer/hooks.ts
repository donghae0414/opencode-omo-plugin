// senpi omo-senpi components/memory/kibitzer/hooks.ts(3be31222a0)를 이식했다.
// 바꾼 점: 입력과 실행 이벤트를 합친다. 도구 호출 ID는 실행 종료 때 지운다. 결과는 이벤트만 추가한다.
import type { ComponentLogger } from "../component-logger"
import type { Plugin } from "@opencode/plugin"
import { safeHook, type Warn } from "../../hooks.ts"
import { textOf } from "./sidecar-core"
import { redactKibitzerEventText } from "./events"
import type { MemoryIdentityContext } from "../context"
import type { KibitzerDelivery } from "./delivery"

export interface KibitzerHookSink {
  onPrompt(payload: unknown, eventCtx: unknown): Promise<void>
  onToolCall(payload: unknown, eventCtx: unknown): Promise<void>
  onToolResult(payload: unknown, eventCtx: unknown): Promise<void>
  onSettled(eventCtx: unknown): Promise<void>
}

export interface KibitzerHooksOptions {
  readonly sink: KibitzerHookSink
  readonly delivery: Pick<
    KibitzerDelivery,
    "onToolResult" | "markRunning" | "markSettled" | "markToolStarted" | "markToolFinished" | "markTurnEnded"
  >
  readonly env: Readonly<Record<string, string | undefined>>
  readonly resolveContext: (sessionId: string) => MemoryIdentityContext | undefined
  readonly resolveSessionId: (eventCtx: unknown) => string | undefined
  readonly logger?: ComponentLogger
}

const CHILD_SENTINELS = ["SENPI_MEMORY_REFLECTION", "SENPI_MEMORY_FACTS"] as const

export function registerKibitzerHooks(pi: KibitzerEvents, options: KibitzerHooksOptions): void {
  const isMemoryChild = (): boolean => CHILD_SENTINELS.some((sentinel) => options.env[sentinel] === "1")

  pi.on(
    "before_agent_start",
    async (payload, eventCtx) => {
      if (isRecord(payload) && payload.preview === true) return undefined
      try {
        if (!isRecord(payload) || payload.type !== "before_agent_start" || typeof payload.prompt !== "string")
          return undefined
        if (isMemoryChild()) return undefined
        const sessionId = options.resolveSessionId(eventCtx)
        if (sessionId !== undefined) options.delivery.markRunning(sessionId)
        await options.sink.onPrompt(payload, eventCtx)
      } catch (error: unknown) {
        options.logger?.warn("omo-senpi kibitzer prompt capture failed", { error: describe(error) })
      }
      return undefined
    },
    { previewSafe: true },
  )

  pi.on("tool_call", async (payload, eventCtx) => {
    try {
      if (isMemoryChild()) return undefined
      await options.sink.onToolCall(payload, eventCtx)
    } catch (error: unknown) {
      options.logger?.warn("omo-senpi kibitzer tool_call capture failed", { error: describe(error) })
    }
    try {
      const sessionId = options.resolveSessionId(eventCtx)
      const toolCallId = toolCallIdOf(payload)
      if (sessionId !== undefined && toolCallId !== undefined) options.delivery.markToolStarted(sessionId, toolCallId)
    } catch (error: unknown) {
      options.logger?.warn("omo-senpi kibitzer tool_call tracking failed", { error: describe(error) })
    }
    return undefined
  })

  pi.on("tool_result", async (payload, eventCtx) => {
    try {
      if (!isMemoryChild()) await options.sink.onToolResult(payload, eventCtx)
    } catch (error: unknown) {
      options.logger?.warn("omo-senpi kibitzer tool_result capture failed", { error: describe(error) })
    }
    try {
      const sessionId = options.resolveSessionId(eventCtx)
      const toolCallId = toolCallIdOf(payload)
      if (sessionId !== undefined && toolCallId !== undefined) options.delivery.markToolFinished(sessionId, toolCallId)
      const context = sessionId === undefined ? undefined : options.resolveContext(sessionId)
      if (sessionId !== undefined && context !== undefined) {

        void options.delivery.onToolResult(sessionId, context, eventCtx).catch((error: unknown) => {
          options.logger?.warn("omo-senpi kibitzer tool_result delivery failed", { error: describe(error) })
        })
      }
    } catch (error: unknown) {
      options.logger?.warn("omo-senpi kibitzer tool_result delivery failed", { error: describe(error) })
    }
    return undefined
  })

  pi.on("turn_end", (_payload, eventCtx) => {
    try {
      const sessionId = options.resolveSessionId(eventCtx)
      if (sessionId !== undefined) options.delivery.markTurnEnded(sessionId)
    } catch (error: unknown) {
      options.logger?.warn("omo-senpi kibitzer turn_end hook failed", { error: describe(error) })
    }
    return undefined
  })

  pi.on(
    "agent_settled",
    async (_payload, eventCtx) => {
      try {
        const sessionId = options.resolveSessionId(eventCtx)
        if (sessionId !== undefined) options.delivery.markSettled(sessionId)
        if (!isMemoryChild()) await options.sink.onSettled(eventCtx)
      } catch (error: unknown) {
        options.logger?.warn("omo-senpi kibitzer settle hook failed", { error: describe(error) })
      }
      return undefined
    },
    { hookLabel: "kibitzer.markSettled" },
  )
}

function toolCallIdOf(payload: unknown): string | undefined {
  return isRecord(payload) && typeof payload.toolCallId === "string" && payload.toolCallId !== ""
    ? payload.toolCallId
    : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// 정규화한 사건은 senpi와 같은 순서로 한 번씩 처리한다.
type Handler = (payload: unknown, context: unknown) => Promise<void> | void
export function createKibitzerEvents() {
  const handlers = new Map<string, Handler>()
  return {
    on(event: string, handle: Handler, _options?: { previewSafe?: boolean; hookLabel?: string }) { handlers.set(event, handle) },
    async emit(event: string, payload: unknown, context: unknown) { await handlers.get(event)?.(payload, context) },
  }
}
export type KibitzerEvents = ReturnType<typeof createKibitzerEvents>
export function sessionIdFrom(context: unknown): string | undefined {
  return isRecord(context) && typeof context.sessionID === "string" ? context.sessionID : undefined
}

// 세션마다 최근 512개 위치만 보관한다. 앞부분을 비운 희소 배열의 인덱스는 원본 도구의 since 값이다.
// 압축, 되돌리기 또는 분기 뒤에는 이전 위치를 재사용하지 않는다. 바뀐 꼬리부터 새 번호를 붙인다.
export function createTranscriptWindow(sessionID: string) {
  let rows: { key: string; cursor: number }[] = []
  let next = 0
  let entries: unknown[] = []
  function narrow() { rows = []; entries = [] }
  function safeArguments(input: unknown) {
    const json = JSON.stringify(input ?? {})
    const clean = redactKibitzerEventText(json)
    return clean === json ? input : clean
  }
  function refresh(snapshot: readonly unknown[]) {
    const tail = snapshot.slice(-512).flatMap((entry) => {
      if (!isRecord(entry) || typeof entry.id !== "string") return []
      const key = sessionID + ":" + entry.id
      const message = entry.message
      if (!isRecord(message) || !Array.isArray(message.content)) return [{ key, entry }]
      const content = message.content.filter(isRecord)
      const parts = content.filter((part) => part.type === "tool").flatMap((part) => {
        if (!isRecord(part.state) || typeof part.id !== "string") return []
        const id = key + ":" + part.id
        const call = { key: id, entry: { type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: part.name, arguments: safeArguments(part.state.input) }] } } }
        if (part.state.status !== "completed" && part.state.status !== "error") return [call]
        return [call, { key: id + ":result", entry: { type: "message", message: { role: "toolResult", toolName: part.name, content: redactKibitzerEventText(textOf(part.state.content)) } } }]
      })
      return [{ key, entry: { ...entry, message: { ...message, content: content.filter((part) => part.type === "text").map((part) => ({ type: "text", text: typeof part.text === "string" ? redactKibitzerEventText(part.text) : "" })) } } }, ...parts]
    }).slice(-512)
    const offset = rows.findIndex((row) => row.key === tail[0]?.key)
    const fresh: unknown[] = []
    let same = offset >= 0
    if (same && rows.length - offset > tail.length) same = false
    rows = tail.map(({ key, entry }, i) => {
      const previous = rows[offset + i]
      if (previous?.key !== key) same = false
      const cursor = same && previous ? previous.cursor : next++
      fresh[cursor] = entry
      return { key, cursor }
    })
    entries = fresh
    return fresh
  }
  return { refresh, narrow, entries: () => entries }
}

type CaptureHost = Pick<Plugin.Context, "event"> & {
  session: Pick<Plugin.Context["session"], "hook" | "context">
  tool: Pick<Plugin.Context["tool"], "hook">
}
export async function bindKibitzerInputs(ctx: CaptureHost, events: KibitzerEvents, deps: {
  warn: Warn
  allow(id: string): Promise<boolean>
  hasPendingInput(id: string): boolean
}) {
  const inputs = new Map<string, Map<string, string>>()
  const seen = new Map<string, Set<string>>()
  const running = new Set<string>()
  function context(sessionID: string) {
    return { sessionID, hasPendingMessages: () => deps.hasPendingInput(sessionID), isIdle: () => !running.has(sessionID) }
  }
  function once(id: string, key: string) {
    const keys = seen.get(id) ?? new Set<string>()
    if (keys.has(key)) return false
    keys.add(key)
    seen.set(id, keys)
    return true
  }
  async function prompt(id: string, messageID: string, text: string) {
    if (!once(id, "input:" + messageID)) return
    running.add(id)
    await events.emit("before_agent_start", { type: "before_agent_start", prompt: text }, context(id))
  }
  await ctx.session.hook("prompt", safeHook(deps.warn, async (event) => {
    if (typeof event.prompt?.text !== "string" || !await deps.allow(event.sessionID)) return
    await prompt(event.sessionID, event.messageID, event.prompt.text)
  }))
  await ctx.tool.hook("execute.before", safeHook(deps.warn, async (event) => {
    const id = event.sessionID
    if (!await deps.allow(id) || !once(id, "call:" + event.messageID + ":" + event.id)) return
    await events.emit("tool_call", { toolName: event.tool, toolCallId: event.id, input: event.input }, context(id))
  }))
  await ctx.tool.hook("execute.after", safeHook(deps.warn, async (event) => {
    const id = event.sessionID
    if (!seen.has(id) || !once(id, "result:" + event.messageID + ":" + event.id)) return
    const content = event.status === "completed" ? event.result.content : event.error?.message
    await events.emit("tool_result", { toolName: event.tool, toolCallId: event.id, content, isError: event.status === "error" }, context(id))
  }))
  function forget(id: string) { inputs.delete(id); seen.delete(id); running.delete(id) }
  const source = ctx.event.subscribe({ types: ["session.inbox.enqueued", "session.inbox.delivered", "session.inbox.cancelled",
    "session.execution.started", "session.execution.failed", "session.execution.interrupted", "session.execution.succeeded", "session.deleted"] })
  const observe = safeHook(deps.warn, async (item: typeof source extends AsyncIterable<infer E> ? E : never) => {
    const id = item.data.sessionID
    switch (item.type) {
      case "session.inbox.enqueued": {
        const input = item.data.item
        if (input.type === "user" || input.type === "synthetic") {
          const queue = inputs.get(id) ?? new Map<string, string>()
          queue.set(item.data.inboxID, input.payload.text)
          inputs.set(id, queue)
        }
        return
      }
      case "session.inbox.cancelled":
        inputs.get(id)?.delete(item.data.inboxID)
        return
      case "session.execution.started":
        running.add(id)
        return
      case "session.inbox.delivered": {
        const key = item.data.inboxID
        const text = inputs.get(id)?.get(key)
        inputs.get(id)?.delete(key)
        if (seen.get(id)?.has("input:" + key) || !await deps.allow(id)) return
        // 재시작 전에 접수한 입력이면 보관된 메시지 ID로 복원한다. move와 수동 압축은 제외한다.
        if (text !== undefined) return prompt(id, key, text)
        const input = (await ctx.session.context({ sessionID: id })).find((m) => m.id === key)
        if (input?.type === "user" || input?.type === "synthetic") await prompt(id, key, input.text)
        return
      }
      case "session.deleted": forget(id); return
      default: {
        running.delete(id)
        const active = seen.delete(id)
        if (!active) return
        await events.emit("turn_end", {}, context(id))
        await events.emit("agent_settled", {}, context(id))
      }
    }
  })
  void safeHook(deps.warn, async () => { for await (const item of source) await observe(item) })()
  return { forget }
}
