// senpi omo-senpi `components/memory/journal-wiring.ts`(`projectSessionEntries`)(oh-my-openagent ceec5ecc4b)를 옮겼다.
// 바꾼 점: senpi 세션 가지의 항목 대신 opencode `session.context`의 메시지를 읽는다.
// - `user`는 user 줄이다. `assistant`의 `text`, `reasoning`, `tool` 조각은 senpi의 text, thinking, toolCall 블록과 같다.
//   도구 결과는 같은 조각의 `state.content`에 있으므로 따로 찾지 않는다. `completed`만 성공 결과이다.
// - `assistant.error`는 senpi `errorMessage`처럼 error 줄이다.
// - `synthetic`, `system`, `skill`은 플러그인이나 하네스가 넣은 메시지이다. senpi가 custom 메시지를 대화로 보지 않는 것처럼 뺀다.
//   압축, idle, 모델·에이전트 바꿈 같은 다른 항목도 senpi가 메시지가 아닌 항목을 건너뛰는 것처럼 건너뛴다.
import type { ProjectedReasoning, ProjectedToolCall, TranscriptProjection } from "./core/journal/entries"

/** 대화 메시지를 transcript journal이 받는 projection으로 바꾼다(omo `projectSessionEntries`). */
export function transcriptProjections(messages: readonly unknown[]): TranscriptProjection[] {
  return messages.flatMap((message) => (isRecord(message) && typeof message.id === "string" ? projections(message.id, message) : []))
}

function projections(messageId: string, message: Readonly<Record<string, unknown>>): TranscriptProjection[] {
  if (message.type === "user") return [{ kind: "user", messageId, text: typeof message.text === "string" ? message.text : "" }]
  if (message.type !== "assistant") return []
  const content = Array.isArray(message.content) ? message.content.filter(isRecord) : []
  const textBlocks = content.flatMap((part) => (part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0 ? [part.text] : []))
  const reasoningBlocks: ProjectedReasoning[] = content.flatMap((part) => (part.type === "reasoning" && typeof part.text === "string" ? [part.text] : []))
  const toolCalls = content.flatMap((part) => (part.type === "tool" ? toolCall(part) : []))
  const error = errorText(message.error)
  return [
    { kind: "assistant", messageId, textBlocks, reasoningBlocks, toolCalls },
    ...(error === undefined || error.trim().length === 0 ? [] : [{ kind: "error" as const, messageId, text: error }]),
  ]
}

function toolCall(part: Readonly<Record<string, unknown>>): ProjectedToolCall[] {
  if (typeof part.id !== "string") return []
  const state = isRecord(part.state) ? part.state : {}
  const argsText = typeof state.input === "string" ? state.input : stringify(state.input)
  const finished = state.status === "completed" || state.status === "error"
  const resultText = Array.isArray(state.content) ? textOf(state.content) : errorText(state.error)
  return [{
    callId: part.id,
    ...(typeof part.name === "string" ? { name: part.name } : {}),
    ...(argsText === undefined ? {} : { argsText }),
    ...(finished ? { resultText: resultText ?? "", resultOk: state.status === "completed" } : {}),
  }]
}

function textOf(content: readonly unknown[]): string {
  return content.flatMap((block) => (isRecord(block) && block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0 ? [block.text] : [])).join("\n")
}

function errorText(error: unknown): string | undefined {
  if (typeof error === "string") return error
  if (!isRecord(error)) return undefined
  return typeof error.message === "string" && error.message.length > 0 ? error.message : stringify(error)
}

function stringify(value: unknown): string | undefined {
  if (value === undefined) return undefined
  try {
    return JSON.stringify(value) ?? undefined
  } catch {
    return String(value)
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
