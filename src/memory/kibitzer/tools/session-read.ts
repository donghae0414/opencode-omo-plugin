// omo 원본 omo-senpi `components/memory/kibitzer/tools/session-read.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점:
// - TypeBox 대신 TypeBox가 만드는 것과 같은 JSON Schema 리터럴과 명시한 매개변수 타입을 쓴다(`./result.ts` 머리 주석).
// - senpi는 `readSession`으로 `sessionManager.getBranch()`를 읽는다. opencode에는 그 branch가 없다. 그래서
//   `createSessionBranchSnapshot`은 `KibitzerTranscriptCursor` 포트를 받는다. 포트는 opencode 메시지·part를 senpi 항목 모양으로
//   정규화한 세션을 돌려준다(`../../recall-session-read.ts` `readSession`·`recallEntries`). 항목 위치가 cursor이다. 그 위치는 세션 ID와
//   메시지·part ID에 단조롭게 대응해야 하고, 압축·되돌리기·fork로 대응이 끊기면 포트가 다시 시드하거나 범위를 명시적으로 좁힌다.
//   포트의 opencode 구현은 `../hooks.ts`의 `createTranscriptWindow`이다. 도구 스키마, cursor 규칙, 숨김 규칙, 출력 텍스트는 omo와 같다(오너 결정 Q6).

import { EXCLUDED_CUSTOM_TYPES, textOf, type RecallSession } from "../../recall-session-read"
import { GATE_ENTRY_TYPE, NUDGED_ENTRY_TYPE, UNAVAILABLE_ENTRY_TYPE } from "../notice"
import type { WakeToolBudget } from "./budget"
import type { KibitzerToolCaps } from "./caps"
import { boundedText, budgeted, okJson, type KibitzerSidecarTool } from "./result"

export const KIBITZER_SESSION_ENTRIES_TOOL_NAME = "session_entries"

/**
 * Custom types the sidecar never sees: the memory-owned hidden channels (a previous hint is not
 * conversation) plus Kibitzer's own audit records, so the sidecar cannot read its own verdicts back.
 */
export const HIDDEN_SESSION_CUSTOM_TYPES: ReadonlySet<string> = new Set([
  ...EXCLUDED_CUSTOM_TYPES,
  NUDGED_ENTRY_TYPE,
  GATE_ENTRY_TYPE,
  UNAVAILABLE_ENTRY_TYPE,
])

/**
 * The parent-maintained branch snapshot. The parent refreshes it inside every hook while
 * the ctx is alive (the host disposes the ctx when the handler returns); the sidecar tool reads only
 * this plain copy, never the live session manager.
 */
/** omo `readSession(eventCtx)`의 자리이다. 훅 이벤트 문맥이 가리키는 세션의 정규화한 항목을 읽는다. 세션이 없으면 undefined이다. */
export interface KibitzerTranscriptCursor {
  read(eventCtx: unknown): Promise<RecallSession | undefined>
}

export interface SessionBranchSnapshot {
  refresh(eventCtx: unknown): Promise<void>
  entries(): readonly unknown[]
}

export function createSessionBranchSnapshot(cursor: KibitzerTranscriptCursor): SessionBranchSnapshot {
  let entries: readonly unknown[] = []
  return {
    async refresh(eventCtx) {
      const session = await cursor.read(eventCtx)
      if (session === undefined) return
      entries = [...session.entries]
    },
    entries: () => entries,
  }
}

export interface SessionEntryRow {
  /** Position in the branch snapshot; pass the last one back as `since` to continue. */
  readonly cursor: number
  readonly type: string
  readonly role?: string
  readonly text?: string
}

export interface SessionEntriesPage {
  readonly entries: readonly SessionEntryRow[]
  /** Cursor to pass as `since` next time; equals the input when nothing new was returned. */
  readonly next_since: number
  /** Hidden entries omitted from this scan (memory channels and Kibitzer records). */
  readonly hidden: number
  readonly truncated: boolean
}

type SessionEntryCaps = Pick<KibitzerToolCaps, "sessionEntries" | "sessionEntryChars">

/** Entries strictly after `since`, hidden types omitted, bounded to `sessionEntries` rows. */
export function sessionEntriesSince(
  entries: readonly unknown[],
  since: number,
  caps: SessionEntryCaps,
): SessionEntriesPage {
  const rows: SessionEntryRow[] = []
  let hidden = 0
  let nextSince = since
  let truncated = false
  for (let cursor = Math.max(0, Math.floor(since) + 1); cursor < entries.length; cursor += 1) {
    const entry = entries[cursor]
    if (!isRecord(entry) || typeof entry.type !== "string") continue
    if (isHidden(entry)) {
      hidden += 1
      continue
    }
    if (rows.length >= caps.sessionEntries) {
      truncated = true
      break
    }
    rows.push(renderRow(cursor, entry, caps.sessionEntryChars))
    nextSince = cursor
  }
  return { entries: rows, next_since: nextSince, hidden, truncated }
}

function isHidden(entry: Record<string, unknown>): boolean {
  if (entry.type === "custom" || entry.type === "custom_message") {
    return typeof entry.customType === "string" && HIDDEN_SESSION_CUSTOM_TYPES.has(entry.customType)
  }
  if (entry.type === "message" && isRecord(entry.message)) {
    return typeof entry.message.customType === "string" && HIDDEN_SESSION_CUSTOM_TYPES.has(entry.message.customType)
  }
  return false
}

function renderRow(cursor: number, entry: Record<string, unknown>, cap: number): SessionEntryRow {
  const type = entry.type as string
  if (type === "message" && isRecord(entry.message)) {
    const message = entry.message
    const role = typeof message.role === "string" ? message.role : undefined
    const text = boundedText(messageText(message), cap)
    return { cursor, type, ...(role === undefined ? {} : { role }), text }
  }
  if (type === "custom_message") return { cursor, type, text: boundedText(textOf(entry.content), cap) }
  return { cursor, type }
}

function messageText(message: Record<string, unknown>): string {
  const parts: string[] = []
  const text = textOf(message.content)
  if (text.length > 0) parts.push(text)
  if (Array.isArray(message.content)) {
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== "toolCall") continue
      const name = typeof block.name === "string" ? block.name : "tool"
      parts.push(`[tool ${name}] ${safeJson(block.arguments)}`)
    }
  }
  if (message.role === "toolResult" && typeof message.toolName === "string")
    parts.unshift(`[result ${message.toolName}]`)
  return parts.join("\n")
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ""
  } catch {
    return String(value)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export const KibitzerSessionEntriesParams = {
  type: "object",
  properties: {
    since: {
      type: "integer",
      minimum: -1,
      description: "Cursor of the last entry already seen; -1 (default) starts from the beginning.",
    },
  },
  additionalProperties: false,
} as const

export interface KibitzerSessionEntriesArgs {
  readonly since?: number
}

export interface KibitzerSessionEntriesToolInput {
  readonly session: Pick<SessionBranchSnapshot, "entries">
  readonly caps: KibitzerToolCaps
  readonly budget: () => WakeToolBudget
}

export function createKibitzerSessionEntriesTool(
  input: KibitzerSessionEntriesToolInput,
): KibitzerSidecarTool<KibitzerSessionEntriesArgs> {
  return {
    name: KIBITZER_SESSION_ENTRIES_TOOL_NAME,
    label: "Kibitzer session",
    description: `Read the primary agent's session entries after a cursor (at most ${input.caps.sessionEntries} per call).`,
    parameters: KibitzerSessionEntriesParams,
    execute: budgeted(input.budget, async (params: KibitzerSessionEntriesArgs) =>
      okJson(sessionEntriesSince(input.session.entries(), params.since ?? -1, input.caps)),
    ),
  }
}
