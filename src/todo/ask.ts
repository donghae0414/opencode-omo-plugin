import type { Plugin } from "@opencode/plugin"
import { sanitizeTodoText } from "./rendering.ts"
import type { TodoAsk } from "./state.ts"

type Messages = Awaited<ReturnType<Plugin.Context["session"]["context"]>>

const ASK_TEXT_LIMIT = 200

/**
 * The ask a newly created list anchors to, as senpi's todo-ask.ts picks it: the session's first list anchors to the
 * first user request, and a later list-creating call is a redirect that anchors to the newest one. Only messages the
 * user typed count; synthetic input such as a goal continuation is not a request.
 */
export function captureListAsk(messages: Messages, firstList: boolean, capturedAt: number): TodoAsk | undefined {
  const requests = messages.flatMap((message) => {
    if (message.type !== "user") return []
    const text = sanitizeTodoText(message.text)
    return text ? [{ entryId: message.id, text }] : []
  })
  const chosen = firstList ? requests[0] : requests.at(-1)
  return chosen ? { entryId: chosen.entryId, text: truncate(chosen.text), capturedAt } : undefined
}

function truncate(text: string) {
  const codePoints = Array.from(text)
  if (codePoints.length <= ASK_TEXT_LIMIT) return text
  return `${codePoints.slice(0, ASK_TEXT_LIMIT).join("")}… (+${codePoints.length - ASK_TEXT_LIMIT} chars)`
}
