// senpi omo-senpi `components/memory/recall-session-read.ts`(oh-my-openagent 3be31222a0)를 옮겼다.
// Session-shaped reads for the kibitzer recall channel: the live ctx snapshot, the
// planner's user-only window, and the judge's dual-role transcript. Memory-owned
// hidden channels are excluded so a previous hint cannot re-enter the query.
//
// 바꾼 점:
// - senpi는 hook ctx의 `sessionManager.getBranch()`로 가지 항목을 읽는다. opencode 플러그인에는 그런 ctx가 없다. 그래서 좁은 포트
//   `RecallSessionReader`(opencode `session.context`)로 세션 ID의 메시지를 읽는다. `session.context`는 마지막 압축 뒤의 메시지만
//   준다(opencode `core/src/session/store.ts:209`, `history.ts:224-265`). 압축 앞의 메시지는 senpi 가지와 달리 읽지 못한다.
// - `recallEntries`가 opencode 메시지를 senpi 가지 항목 모양으로 바꾼다. 그래서 아래의 planner, judge, 언급 색인 코드는 omo와 같다.
//   - `user`는 role `user`의 `message` 항목이다. 본문은 `text`이다.
//   - `assistant`는 role `assistant`의 `message` 항목이다. 내용은 opencode 조각(text, reasoning, tool) 그대로이다. `textOf`는
//     `text` 조각만 읽는다. 도구 인자와 결과는 tool 조각의 `state`에 있으므로, 언급 색인은 senpi의 toolCall/toolResult처럼 그것을 본다.
//   - memory가 사용자 메시지 metadata에 남긴 숨은 notice(`notice.ts`)와 recall 힌트(`recall-drain.ts`)는 senpi가 숨은 메시지를
//     `custom_message` 항목으로 남기는 것처럼, 그 사용자 항목 바로 뒤의 `custom_message` 항목이 된다. 그래서 omo처럼 planner와
//     judge는 그것을 빼고, 언급 색인은 그것을 본다.
//   - `synthetic`, `system`, `skill`은 플러그인과 하네스가 넣은 메시지이다. senpi custom 메시지처럼 `custom_message` 항목이 된다.
//   - 다른 메시지(압축, shell, idle 등)는 그대로 `custom` 항목이 된다. senpi가 가지의 다른 항목을 언급 색인에 넣는 것과 같다.
// - planner는 user만, judge는 user와 assistant를 본다(omo와 같음).
import type { Plugin } from "@opencode/plugin"

import { MEMORY_NOTICE_MARK } from "./notice.ts"
import { RECALL_CUSTOM_TYPE } from "./recall-notice"

export { RECALL_CUSTOM_TYPE } from "./recall-notice"

/** omo `prompt.ts`의 `MEMORY_NOTICE_CUSTOM_TYPE`이다. `<memory_notice>`가 바뀐 `custom_message` 항목의 이름이다. */
export const MEMORY_NOTICE_CUSTOM_TYPE = "omo-memory:notice"

/** Newest conversation texts feeding the query planner; older turns are not what the user is on. */
export const RECALL_TEXT_WINDOW = 6

// Memory-owned hidden channels. Their content is derived FROM memory, so feeding them back into
// the query planner would make recall search for the hint it just injected.
export const EXCLUDED_CUSTOM_TYPES: ReadonlySet<string> = new Set([
  RECALL_CUSTOM_TYPE,
  "omo-memorian:recall",
  MEMORY_NOTICE_CUSTOM_TYPE,
])

/** 사용자 메시지 metadata의 숨은 문맥 키와 그것이 바뀐 `custom_message` 항목 이름이다. 순서는 `notice.ts`가 넣는 순서이다. */
const HIDDEN_METADATA_TYPES: readonly (readonly [string, string])[] = [
  [MEMORY_NOTICE_MARK, MEMORY_NOTICE_CUSTOM_TYPE],
  [RECALL_CUSTOM_TYPE, RECALL_CUSTOM_TYPE],
]

/** recall이 세션을 읽는 좁은 포트이다. opencode `session.context`이다. */
export type RecallSessionReader = Pick<Plugin.Context["session"], "context">

/** One line of the judge's transcript window: both roles, oldest first. */
export interface RecallTranscriptTurn {
  readonly role: "user" | "assistant"
  readonly text: string
}

/**
 * The ctx-derived half of a settle, read synchronously while the ctx is still alive. The kibitzer
 * gate detaches its launch, and the host disposes the ctx as soon as the settle handler returns, so
 * the gate captures this first and the async work consumes only these plain values.
 */
export interface RecallSessionSnapshot {
  readonly id: string
  readonly entries: readonly unknown[]
}

export interface RecallSession {
  readonly id: string
  readonly entries: readonly unknown[]
}

/**
 * The judge's window, oldest first: both roles, memory-owned hidden channels excluded for the same
 * reason the planner excludes them - a previous hint is not conversation.
 */
export function judgeTranscript(entries: readonly unknown[]): RecallTranscriptTurn[] {
  const turns: RecallTranscriptTurn[] = []
  for (let index = entries.length - 1; index >= 0 && turns.length < RECALL_TEXT_WINDOW; index -= 1) {
    const turn = judgeTurn(entries[index])
    if (turn !== undefined) turns.push(turn)
  }
  return turns.reverse()
}

function judgeTurn(entry: unknown): RecallTranscriptTurn | undefined {
  if (!isRecord(entry)) return undefined
  if (entry.type !== "message") return undefined
  const message = entry.message
  if (!isRecord(message)) return undefined
  if (message.role !== "user" && message.role !== "assistant") return undefined
  if (typeof message.customType === "string" && EXCLUDED_CUSTOM_TYPES.has(message.customType)) return undefined
  const text = textOf(message.content)
  if (text.trim().length === 0) return undefined
  return { role: message.role, text }
}

/** 세션의 지금 문맥을 읽는다. senpi `readSession(eventCtx)`의 자리이다. */
export async function readSession(reader: RecallSessionReader, sessionId: string): Promise<RecallSession | undefined> {
  if (sessionId.length === 0) return undefined
  const messages: unknown = await reader.context({ sessionID: sessionId as never })
  if (!Array.isArray(messages)) return undefined
  return { id: sessionId, entries: recallEntries(messages) }
}

/** opencode 메시지를 senpi 가지 항목 모양으로 바꾼다. 위 헤더의 규칙을 따른다. */
export function recallEntries(messages: readonly unknown[]): unknown[] {
  return messages.flatMap((message) => (isRecord(message) && typeof message.id === "string" ? entriesOf(message, message.id) : []))
}

function entriesOf(message: Readonly<Record<string, unknown>>, id: string): unknown[] {
  if (message.type === "user") {
    const text = typeof message.text === "string" ? message.text : ""
    return [{ type: "message", id, message: { role: "user", content: [{ type: "text", text }] } }, ...hiddenEntries(id, message.metadata)]
  }
  if (message.type === "assistant") {
    return [{ type: "message", id, message: { role: "assistant", content: Array.isArray(message.content) ? message.content : [] } }]
  }
  if (message.type === "synthetic" || message.type === "system" || message.type === "skill") {
    const content = typeof message.text === "string" ? message.text : ""
    return [{ type: "custom_message", id, customType: `opencode:${message.type}`, content, display: false }]
  }
  return [{ type: "custom", id, data: message }]
}

function hiddenEntries(id: string, metadata: unknown): unknown[] {
  if (!isRecord(metadata)) return []
  return HIDDEN_METADATA_TYPES.flatMap(([key, customType]) => {
    const content = metadata[key]
    return typeof content === "string" ? [{ type: "custom_message", id: `${id}:${customType}`, customType, content, display: false }] : []
  })
}

/**
 * Newest-first USER texts for the planner. Memory-owned hidden custom messages are skipped: senpi
 * persists an injected recall block as a `custom_message` branch entry, so an unfiltered window
 * would rediscover the previous hint instead of the live conversation.
 */
export function userTexts(entries: readonly unknown[]): string[] {
  const texts: string[] = []
  for (let index = entries.length - 1; index >= 0 && texts.length < RECALL_TEXT_WINDOW; index -= 1) {
    const text = userText(entries[index])
    if (text !== undefined) texts.push(text)
  }
  return texts
}

export function userText(entry: unknown): string | undefined {
  const text = userTurnText(entry)
  return text === undefined || text.trim().length === 0 ? undefined : text
}

/** The text of a real user turn, possibly empty (an image-only message); undefined for anything that is not a user turn. */
export function userTurnText(entry: unknown): string | undefined {
  if (!isRecord(entry)) return undefined
  if (entry.type === "custom_message" || entry.type === "custom") return undefined
  if (entry.type !== "message") return undefined
  const message = entry.message
  if (!isRecord(message)) return undefined
  if (message.role !== "user") return undefined
  if (typeof message.customType === "string" && EXCLUDED_CUSTOM_TYPES.has(message.customType)) return undefined
  return textOf(message.content)
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts: string[] = []
  for (const block of content) {
    if (!isRecord(block) || block.type !== "text") continue
    if (typeof block.text === "string") parts.push(block.text)
  }
  return parts.join("\n")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
