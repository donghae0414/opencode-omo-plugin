// senpi builtin/compaction/context-reduction.ts(c9c559e711)를 opencode 훅 메시지에 맞게 옮겼다. 세 변환(연속 도구 결과 접기,
// 오래된 assistant 텍스트 줄이기, 오래된 도구 결과 지우기), 도구 이름 목록, 값, 표시 문구는 원본과 같다.
// 수정: senpi `toolResult` 메시지 하나는 opencode `tool-result` part 하나이다. 접기는 assistant 메시지의 첫 도구 호출과 바로 다음
// `tool` 메시지의 같은 id 결과를 한 동작으로 본다(senpi는 다음 메시지가 그 호출의 결과일 때). 지우기는 결과 part마다 센다.
// 이 플러그인은 frontier(`frontier.ts`)를 거쳐서만 쓰므로 통계 값과 사용하지 않는 옵션은 옮기지 않았다.
import { toolCalls, withResultText, type HookMessage, type ToolResultPart } from "./messages.ts"

const READ_TOOL_NAMES = new Set(["read", "Read", "read_file"])
const SEARCH_TOOL_NAMES = new Set(["grep", "Grep", "glob", "Glob"])
const SHELL_TOOL_NAMES = new Set(["bash", "Bash", "shell", "shell_execute"])
const CLEARABLE_TOOL_NAMES = new Set(["read", "Read", "read_file", "write", "Write", "edit", "Edit", "grep", "Grep", "glob", "Glob", "bash", "Bash", "shell"])
const MIN_GROUP_SIZE = 2
const MAX_ASSISTANT_TEXT_TOKENS = 800
const MIN_SAVINGS_TOKENS = 100
const CLEARED_PLACEHOLDER = "[tool result cleared]"
const REPLACEMENT_TEMPLATE = "[response shrunk - {original_tokens} → {shrunk_tokens} tokens]"
const MAX_HINTS_IN_LABEL = 5
const MAX_HINT_LENGTH = 80
const SHRUNK_RESPONSE_RATIO = 0.3
const GATE_RATIO = 0.5

type Kind = "read" | "search" | "shell"
type Operation = { readonly type: Kind; readonly assistantIndex: number; readonly resultIndex: number; readonly callID: string; readonly hint?: string }

/** senpi `shouldApplyContextReduction`: 사용량이 창의 절반 이상일 때만 처음 건다. */
export function shouldApplyContextReduction(usageTokens: number, contextWindow: number): boolean {
  return contextWindow > 0 && usageTokens >= contextWindow * GATE_RATIO
}

/**
 * frontier가 고정된 앞부분에 쓰는 축소이다. senpi `reduceContextWithFrontier`의 `reducePrefix`처럼 최근 보호를 모두 0으로 두고
 * 세 변환을 차례로 적용한다(접기 `protectRecentMessages: 0`, 줄이기 `protectRecentTokens: 0`, 지우기 `keepRecent: 0`).
 */
export function reducePrefix(messages: HookMessage[]): HookMessage[] {
  return clearOldToolResults(microCompactAssistantText(collapseConsecutiveToolResults(messages)))
}

export function collapseConsecutiveToolResults(messages: HookMessage[]): HookMessage[] {
  const next = messages.slice()
  for (const group of groupConsecutive(collectOperations(messages))) {
    if (group.length < MIN_GROUP_SIZE) continue
    const label = buildGroupLabel(group[0]!.type, group)
    for (const op of group) next[op.resultIndex] = replaceResult(next[op.resultIndex]!, op.callID, () => label)
  }
  return next
}

export function microCompactAssistantText(messages: HookMessage[]): HookMessage[] {
  return messages.map((message) => {
    if (message.role !== "assistant" || message.content.length === 0 || !message.content.every((part) => part.type === "text")) return message
    const originalText = message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n")
    const originalTokens = approxTextTokens(originalText)
    if (originalTokens <= MAX_ASSISTANT_TEXT_TOKENS) return message
    const shrunk = buildShrunkText(originalText, originalTokens)
    if (originalTokens - shrunk.tokens < MIN_SAVINGS_TOKENS) return message
    return { ...message, content: [{ type: "text", text: shrunk.text }] } as HookMessage
  })
}

export function clearOldToolResults(messages: HookMessage[]): HookMessage[] {
  return messages.map((message) => {
    if (message.role !== "tool") return message
    return { ...message, content: message.content.map((part) => (CLEARABLE_TOOL_NAMES.has(part.name) ? withResultText(part, CLEARED_PLACEHOLDER) : part)) } as HookMessage
  })
}

function collectOperations(messages: readonly HookMessage[]): Operation[] {
  const operations: Operation[] = []
  for (let index = 0; index < messages.length; ) {
    const call = toolCalls(messages[index]!)[0]
    const next = messages[index + 1]
    const type = call && next?.role === "tool" && next.content.some((part) => part.id === call.id) ? classify(call.name) : undefined
    if (!call || !type) {
      index += 1
      continue
    }
    operations.push({ type, assistantIndex: index, resultIndex: index + 1, callID: call.id, hint: extractHint(type, call.input) })
    index += 2
  }
  return operations
}

function groupConsecutive(operations: readonly Operation[]): Operation[][] {
  const groups: Operation[][] = []
  for (const op of operations) {
    const current = groups.at(-1)
    const prev = current?.at(-1)
    if (current && prev && op.type === prev.type && op.assistantIndex === prev.resultIndex + 1) current.push(op)
    else groups.push([op])
  }
  return groups
}

function classify(name: string): Kind | undefined {
  if (READ_TOOL_NAMES.has(name)) return "read"
  if (SEARCH_TOOL_NAMES.has(name)) return "search"
  if (SHELL_TOOL_NAMES.has(name)) return "shell"
  return undefined
}

function extractHint(type: Kind, input: unknown): string | undefined {
  const args = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}
  if (type === "read") {
    const path = args.path ?? args.file_path ?? args.filePath
    return typeof path === "string" && path.length > 0 ? truncateHint(path) : undefined
  }
  if (type === "search") {
    const path = typeof args.path === "string" ? args.path : undefined
    const pattern = [args.pattern, args.glob, args.query].find((value): value is string => typeof value === "string" && value.length > 0)
    if (path && pattern) return truncateHint(`${path}:${pattern}`)
    const single = path ?? pattern
    return single ? truncateHint(single) : undefined
  }
  const command = args.command ?? args.cmd
  return typeof command === "string" && command.length > 0 ? truncateHint(command) : undefined
}

function truncateHint(value: string): string {
  return value.length <= MAX_HINT_LENGTH ? value : `${value.slice(0, MAX_HINT_LENGTH - 1)}…`
}

function buildGroupLabel(type: Kind, operations: readonly Operation[]): string {
  const hints = operations.flatMap((op) => (op.hint ? [op.hint] : [])).slice(0, MAX_HINTS_IN_LABEL)
  const noun = type === "read" ? "read results" : type === "search" ? "search results" : "shell results"
  if (hints.length === 0) return `[${operations.length} ${noun}]`
  const more = operations.length - hints.length
  return `[${operations.length} ${noun}: ${hints.join(", ")}${more > 0 ? `, and ${more} more` : ""}]`
}

function replaceResult(message: HookMessage, callID: string, text: (part: ToolResultPart) => string): HookMessage {
  if (message.role !== "tool") return message
  return { ...message, content: message.content.map((part) => (part.id === callID ? withResultText(part, text(part)) : part)) } as HookMessage
}

function buildShrunkText(originalText: string, originalTokens: number): { readonly text: string; readonly tokens: number } {
  const targetTextTokens = Math.max(1, Math.floor(MAX_ASSISTANT_TEXT_TOKENS * SHRUNK_RESPONSE_RATIO))
  const truncatedText = originalText.slice(0, Math.max(0, Math.floor(originalText.length * (targetTextTokens / originalTokens))))
  let shrunkTokens = 0
  let shrunkText = ""
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const replacement = REPLACEMENT_TEMPLATE.split("{original_tokens}").join(String(originalTokens)).split("{shrunk_tokens}").join(String(shrunkTokens))
    const candidate = truncatedText.length > 0 ? `${truncatedText}\n\n${replacement}` : replacement
    const tokens = approxTextTokens(candidate)
    shrunkText = candidate
    if (tokens === shrunkTokens) return { text: candidate, tokens }
    shrunkTokens = tokens
  }
  return { text: shrunkText, tokens: approxTextTokens(shrunkText) }
}

function approxTextTokens(text: string): number {
  return text ? Math.ceil(text.length / 4) : 0
}

