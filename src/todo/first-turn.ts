import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { safeHook } from "../hooks.ts"
import type { Warn } from "../hooks.ts"

// Shipped verbatim from senpi's todotools first-turn.ts.
export const FIRST_TURN_REMINDER = `<system-reminder>
This is the first request of the session. Before continuing, call the todo tool with op "init" and a phased list covering the whole request end to end, with only the phases this request needs - a question is one task, and its reply is the answer itself, with no handoff block. Give every task a unique 5-10 word label; phase names are short noun phrases. Then continue the request in this same turn - the init is not a turn by itself.
</system-reminder>`

const TRAILING_CLOSERS = /[\s"'`\u2018\u2019\u201C\u201D)\]}]+$/u

type Context = Pick<Plugin.Context, "event"> & {
  readonly session: Pick<Plugin.Context["session"], "context" | "hook">
  readonly storage: Pick<Plugin.Context["storage"], "get" | "set" | "remove">
}
type RequestMessage = SessionContext["messages"][number]

const KEY_PREFIX = "first-turn:"

/** 저장한 결정이다. `request`는 무장한 첫 요청의 텍스트이고, 무장하지 않은 세션은 `null`이다. */
function storedRequest(value: unknown): string | null | undefined {
  if (typeof value !== "object" || value === null || !("request" in value)) return undefined
  return typeof value.request === "string" ? value.request : null
}

/**
 * The first-turn plan opener. senpi adds a hidden reminder message when a session's first typed request arrives and
 * that message stays in the history. A context hook keeps nothing, so the reminder is placed right after the first
 * request in every request of a session whose first request armed it; near the head it never moves a cache point.
 * Like senpi it never arms for a question or an exclamation, for a session that opened with synthetic input (a goal
 * continuation), or when the decision is first made after the session's first turn (the plugin loaded mid-session).
 * senpi의 리마인더는 세션 기록에 남아서 재시작 뒤에도 있다. 그래서 결정을 `ctx.storage`의 `first-turn:<sessionID>` 키에 둔다.
 * 서버를 다시 시작해도 같은 세션은 리마인더를 계속 받는다. 세션을 지우면(`session.deleted`) 키도 지운다.
 */
export async function registerFirstTurnReminder(ctx: Context, warn: Warn) {
  const { session, storage } = ctx
  await session.hook("context", safeHook(warn, async (event: SessionContext) => {
    if (!Object.hasOwn(event.tools, "todo")) return
    // 무장하지 않은 결정(`null`)도 저장한 결정이다. 키가 없을 때(`undefined`)만 기록을 읽고 결정한다.
    const stored = storedRequest(await storage.get(KEY_PREFIX + event.sessionID))
    const request = stored === undefined ? await decide(event.sessionID) : stored
    if (request === undefined || request === null) return
    const index = event.messages.findIndex((message) => message.role === "user" && textOf(message).includes(request))
    if (index === -1 || textOf(event.messages[index + 1]) === FIRST_TURN_REMINDER) return
    event.messages.splice(index + 1, 0, { role: "user", content: [{ type: "text", text: FIRST_TURN_REMINDER }] })
  }))
  const events = ctx.event.subscribe({ types: ["session.deleted"] })
  void safeHook(warn, async () => {
    for await (const event of events) await storage.remove(KEY_PREFIX + event.data.sessionID)
  })()

  async function decide(sessionID: string) {
    const stored = await session.context({ sessionID: sessionID as Parameters<Context["session"]["context"]>[0]["sessionID"] })
    const requests = stored.filter((message) => message.type === "user" || message.type === "synthetic")
    const first = requests[0]
    if (first === undefined) return undefined
    const answered = stored.some((message) => message.type === "assistant" && message.time.completed !== undefined)
    const request = first.type === "user" && requests.length === 1 && !answered ? workRequest(first.text) : undefined
    await storage.set(KEY_PREFIX + sessionID, { request: request ?? null })
    return request ?? null
  }
}

function workRequest(text: string) {
  const request = text.trim().replace(TRAILING_CLOSERS, "")
  return request === "" || /[?!\uFF1F\uFF01]$/u.test(request) ? undefined : text.trim()
}

function textOf(message: RequestMessage | undefined) {
  if (message === undefined) return ""
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
}
