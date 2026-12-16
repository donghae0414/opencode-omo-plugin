// senpi `core/compaction/compaction.ts`(c9c559e711)의 토큰 추정(`estimateTokens`, `weightedChars`, 이미지 4,800자)과
// `overflow-retry.ts`의 요청 크기 추정(`estimateTotalTokens`, CJK 보정)을 opencode 훅 메시지에 맞게 옮겼다. 계산은 원본과 같다.
// 수정: senpi는 도구 결과마다 `toolResult` 메시지가 하나이다. opencode는 `tool` 메시지 하나에 `tool-result` part가 여럿일 수 있다.
// 그래서 메시지 추정은 part를 모두 더하고, 결과 하나를 다루는 함수는 part 단위이다. senpi의 메시지별 추정 캐시는 빠르기만
// 바꾸므로 옮기지 않았다.
import type { SessionRequestMessage } from "@opencode/plugin/promise/session"

export type HookMessage = SessionRequestMessage
type Part = HookMessage["content"][number]
export type ToolResultPart = Extract<Part, { readonly type: "tool-result" }>
export type ToolCallPart = Extract<Part, { readonly type: "tool-call" }>

const ESTIMATED_IMAGE_CHARS = 4800
const BASE64_RUN_RE = /[A-Za-z0-9+/=_-]{512,}/g
const BASE64_CHAR_WEIGHT = 4
const CJK_RUN_RE = /[\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{2FA1F}]+/gu
const CJK_CHAR_WEIGHT = 3

/** senpi `estimateTokens`: 메시지의 글자 수를 4로 나눈다. */
export function estimateMessageTokens(message: HookMessage): number {
  return Math.ceil(message.content.reduce((chars, part) => chars + partChars(part), 0) / 4)
}

/** senpi `estimateTotalTokens`: 메시지마다 `estimateTokens`에 직렬화 텍스트의 CJK 보정을 더한다. */
export function estimateTotalTokens(messages: readonly HookMessage[]): number {
  return messages.reduce((total, message) => total + estimateWireTokens(message), 0)
}

/** 텍스트 하나를 사용자 메시지로 보았을 때의 `estimateTokens`이다. */
export function estimateTextTokens(text: string): number {
  return Math.ceil(weightedChars(text) / 4)
}

export function estimateWireTokens(message: HookMessage): number {
  return estimateMessageTokens(message) + Math.ceil(cjkExtraChars(JSON.stringify(message)) / 4)
}

export function cjkExtraChars(text: string): number {
  let extra = 0
  for (const match of text.matchAll(CJK_RUN_RE)) extra += match[0].length * (CJK_CHAR_WEIGHT - 1)
  return extra
}

/** 도구 결과가 모델에 가는 텍스트이다. `json`은 JSON 문자열, `content`는 text 블록을 이은 것이다. */
export function resultText(part: ToolResultPart): string {
  const result = part.result
  if (result.type === "content") return result.value.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("")
  return typeof result.value === "string" ? result.value : JSON.stringify(result.value) ?? String(result.value)
}

/** 텍스트를 바꾼 결과이다. `content` 결과의 text 아닌 블록(이미지 등)은 senpi처럼 텍스트 뒤에 남긴다. */
export function withResultText(part: ToolResultPart, text: string): ToolResultPart {
  if (part.result.type !== "content") return { ...part, result: { type: "text", value: text } }
  const media = part.result.value.filter((block) => block.type !== "text")
  return { ...part, result: { type: "content", value: [{ type: "text", text }, ...media] } }
}

export function toolResults(message: HookMessage): ToolResultPart[] {
  return message.content.flatMap((part) => (part.type === "tool-result" ? [part] : []))
}

export function toolCalls(message: HookMessage): ToolCallPart[] {
  return message.content.flatMap((part) => (part.type === "tool-call" ? [part] : []))
}

export function messageText(message: HookMessage): string {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
}

function partChars(part: Part): number {
  switch (part.type) {
    case "text":
      return weightedChars(part.text)
    case "reasoning":
      return part.text.length
    case "tool-call":
      return part.name.length + weightedChars(JSON.stringify(part.input) ?? "")
    case "tool-result":
      return resultChars(part)
    case "media":
      return ESTIMATED_IMAGE_CHARS
    default:
      return 0
  }
}

function resultChars(part: ToolResultPart): number {
  if (part.result.type !== "content") return weightedChars(resultText(part))
  return part.result.value.reduce((chars, block) => chars + (block.type === "text" ? weightedChars(block.text) : ESTIMATED_IMAGE_CHARS), 0)
}

function weightedChars(text: string): number {
  let chars = text.length
  for (const match of text.matchAll(BASE64_RUN_RE)) chars += match[0].length * (BASE64_CHAR_WEIGHT - 1)
  return chars
}
