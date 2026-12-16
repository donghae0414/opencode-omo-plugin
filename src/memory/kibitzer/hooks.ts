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
// 행의 번호는 행 ID(세션, 메시지, 도구 part, 결과 단계)마다 유지한다. 병렬 도구 하나의 결과 행이 중간에 들어와도
// 다른 행의 번호는 바뀌지 않고 새 행만 새 번호를 받는다. 압축(`narrow`), 되돌리기, 다른 분기로 전에 본 행이 꼬리에서
// 사라지면 그 뒤의 위치는 다시 쓰지 않고 새 번호를 붙인다.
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
    const keys = new Set(tail.map(({ key }) => key))
    const known = new Map(rows.map((row) => [row.key, row.cursor]))
    // 꼬리의 첫 행 뒤에서 사라진 첫 행이 끝난 분기의 시작이다. 그 행부터의 번호는 다시 주지 않는다.
    const cut = offset < 0 ? -Infinity : rows.slice(offset).find((row) => !keys.has(row.key))?.cursor ?? Infinity
    rows = tail.map(({ key, entry }) => {
      const previous = known.get(key)
      const cursor = previous !== undefined && previous < cut ? previous : next++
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
  // 입력 본문이다. `queued`는 inbox에 들어간(enqueued) 입력이다. 접수 훅 뒤에 접수가 실패한 입력은 inbox 사건이 없으므로
  // 실행 끝에서 지운다. 큐에 들어간 입력은 다음 실행에서 전달되므로 전달·취소 때까지 둔다.
  const inputs = new Map<string, Map<string, { readonly text: string; readonly queued: boolean }>>()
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
  // 입력 ID마다 한 번만 깨운다. opencode는 입력마다 delivered를 한 번 낸다(core/src/session/inbox.ts:592-610).
  // 실행이 끝난 입력은 다시 전달되지 않으므로 `seen`처럼 실행 끝에서 지운다.
  const started = new Map<string, Set<string>>()
  function remember(id: string, inboxID: string, text: string, queued: boolean) {
    const queue = inputs.get(id) ?? new Map<string, { readonly text: string; readonly queued: boolean }>()
    queue.set(inboxID, { text, queued })
    inputs.set(id, queue)
  }
  async function prompt(id: string, inboxID: string, text: string) {
    const keys = started.get(id) ?? new Set<string>()
    if (keys.has(inboxID)) return
    keys.add(inboxID)
    started.set(id, keys)
    once(id, "input:" + inboxID)
    running.add(id)
    await events.emit("before_agent_start", { type: "before_agent_start", prompt: text }, context(id))
  }
  // omo는 `before_agent_start`에서만 입력을 잡는다(omo `kibitzer/hooks.ts:39-49`). opencode `prompt` 훅은 접수 전이고
  // 큐에만 넣는 입력에도 실행된다(core/src/session/prompt.ts:42-68). 그래서 여기서는 본문만 보관하고, 입력이 실제로
  // 기록에 들어간 `session.inbox.delivered`(core/src/session/inbox.ts:588-615)에서 깨운다.
  await ctx.session.hook("prompt", safeHook(deps.warn, async (event) => {
    if (typeof event.prompt?.text === "string" && await deps.allow(event.sessionID)) remember(event.sessionID, event.messageID, event.prompt.text, false)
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
  function forget(id: string) { inputs.delete(id); seen.delete(id); running.delete(id); started.delete(id) }
  const source = ctx.event.subscribe({ types: ["session.inbox.enqueued", "session.inbox.delivered", "session.inbox.cancelled",
    "session.execution.started", "session.execution.failed", "session.execution.interrupted", "session.execution.succeeded", "session.deleted"] })
  const observe = safeHook(deps.warn, async (item: typeof source extends AsyncIterable<infer E> ? E : never) => {
    const id = item.data.sessionID
    switch (item.type) {
      case "session.inbox.enqueued": {
        const input = item.data.item
        if ((input.type === "user" || input.type === "synthetic") && await deps.allow(id)) remember(id, item.data.inboxID, input.payload.text, true)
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
        const text = inputs.get(id)?.get(key)?.text
        inputs.get(id)?.delete(key)
        if (started.get(id)?.has(key) || !await deps.allow(id)) return
        // 재시작 전에 접수한 입력이면 보관된 메시지 ID로 복원한다. move와 수동 압축은 제외한다.
        if (text !== undefined) return prompt(id, key, text)
        const input = (await ctx.session.context({ sessionID: id })).find((m) => m.id === key)
        if (input?.type === "user" || input?.type === "synthetic") await prompt(id, key, input.text)
        return
      }
      case "session.deleted": forget(id); return
      default: {
        running.delete(id)
        started.delete(id)
        const queue = inputs.get(id)
        if (queue !== undefined) {
          for (const [key, input] of queue) if (!input.queued) queue.delete(key)
          if (queue.size === 0) inputs.delete(id)
        }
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
