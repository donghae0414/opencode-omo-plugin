import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"

// Shipped verbatim from senpi's todotools first-turn.ts.
export const FIRST_TURN_REMINDER = `<system-reminder>
This is the first request of the session. Before continuing, call the todo tool with op "init" and a phased list covering the whole request end to end, with only the phases this request needs - a question is one task, and its reply is the answer itself, with no handoff block. Give every task a unique 5-10 word label; phase names are short noun phrases. Then continue the request in this same turn - the init is not a turn by itself.
</system-reminder>`

const TRAILING_CLOSERS = /[\s"'`\u2018\u2019\u201C\u201D)\]}]+$/u

type Session = Pick<Plugin.Context["session"], "context">
type RequestMessage = SessionContext["messages"][number]

/**
 * The first-turn plan opener. senpi adds a hidden reminder message when a session's first typed request arrives and
 * that message stays in the history. A context hook keeps nothing, so the reminder is placed right after the first
 * request in every request of a session whose first request armed it; near the head it never moves a cache point.
 * Like senpi it never arms for a question or an exclamation, for a session that opened with synthetic input (a goal
 * continuation), or when the decision is first made after the session's first turn (the plugin loaded mid-session).
 */
export function createFirstTurnReminder(session: Session) {
  const armed = new Map<string, string | null>()
  return async (event: SessionContext) => {
    if (!Object.hasOwn(event.tools, "todo")) return
    const request = armed.get(event.sessionID) ?? await decide(event.sessionID)
    if (request === undefined || request === null) return
    const index = event.messages.findIndex((message) => message.role === "user" && textOf(message).includes(request))
    if (index === -1 || textOf(event.messages[index + 1]) === FIRST_TURN_REMINDER) return
    event.messages.splice(index + 1, 0, { role: "user", content: [{ type: "text", text: FIRST_TURN_REMINDER }] })
  }

  async function decide(sessionID: string) {
    const stored = await session.context({ sessionID: sessionID as Parameters<Session["context"]>[0]["sessionID"] })
    const requests = stored.filter((message) => message.type === "user" || message.type === "synthetic")
    const first = requests[0]
    if (first === undefined) return undefined
    const answered = stored.some((message) => message.type === "assistant" && message.time.completed !== undefined)
    const request = first.type === "user" && requests.length === 1 && !answered ? workRequest(first.text) : undefined
    armed.set(sessionID, request ?? null)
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
