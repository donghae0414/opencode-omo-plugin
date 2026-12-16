// senpi(c9c559e711)의 결정적 가지치기를 opencode 훅 메시지에 맞게 옮겼다. 규칙과 값은 원본과 같다.
// - builtin/compaction/tool-truncation.ts: 4,096바이트를 넘는 결과의 앞 800자·뒤 400자와 `<truncated:…>` 표시, 예산 안 들기.
// - builtin/compaction/emergency-prune.ts: 창의 95%에서 걸고 85%에서 푸는 latch, 결과 줄이기 뒤 오래된 메시지 지우기.
// - core/compaction/overflow-retry.ts: `pruneOldMessagesToBudget`, `boundSummarizationInput`(요약 입력은 창의 60%).
// 수정: senpi `toolResult` 메시지 하나는 opencode `tool-result` part 하나이다. 도구 쌍을 지울 때는 assistant 메시지와 그 호출 id의
// 결과 part를 같이 지우고, 비게 된 `tool` 메시지도 지운다. senpi의 사용자 메시지 `bashExecution` 형식은 opencode에 없다.
import {
  estimateTotalTokens, estimateWireTokens, messageText, resultText, toolCalls, toolResults, withResultText,
  type HookMessage, type ToolResultPart,
} from "./messages.ts"

const PER_RESULT_TRUNCATE_THRESHOLD_BYTES = 4096
const TRUNCATION_HEAD_CHARS = 800
const TRUNCATION_TAIL_CHARS = 400
const TRUNCATION_MARKER_RE = /<truncated:\d+ bytes original[^>]*>/
const EMERGENCY_CONTEXT_TARGET_RATIO = 0.95
const EMERGENCY_CONTEXT_RELEASE_RATIO = 0.85
export const SUMMARIZATION_INPUT_BUDGET_RATIO = 0.6
const MIN_HISTORY_BUDGET_TOKENS = 256
const TRUNCATED_REQUEST_MIN_CHARS = 200
const TRUNCATION_NOTE = /\n\n\[\.\.\. (\d+) more characters truncated\]$/

export interface EmergencyPruneLatch {
  engaged: boolean
}

/** senpi `hardLimitEmergencyPrune`이다. 걸리면 결과를 줄이고, 그래도 넘으면 오래된 메시지를 지우고 압축이 필요하다고 알린다. */
export function hardLimitEmergencyPrune(
  messages: HookMessage[],
  contextWindow: number,
  latch: EmergencyPruneLatch,
): { readonly messages: HookMessage[]; readonly needsAggressiveCompaction: boolean } {
  const targetTokens = Math.floor(contextWindow * EMERGENCY_CONTEXT_TARGET_RATIO)
  const releaseTokens = Math.floor(contextWindow * EMERGENCY_CONTEXT_RELEASE_RATIO)
  const totalTokens = estimateTotalTokens(messages)
  latch.engaged = latch.engaged ? totalTokens > releaseTokens : totalTokens > targetTokens
  if (!latch.engaged) return { messages, needsAggressiveCompaction: false }
  const noLlmPruned = mapResults(pruneToolResults(messages, contextWindow, SUMMARIZATION_INPUT_BUDGET_RATIO), truncateResult)
  if (estimateTotalTokens(noLlmPruned) <= targetTokens) return { messages: noLlmPruned, needsAggressiveCompaction: false }
  return { messages: pruneOldMessagesToBudget(noLlmPruned, targetTokens), needsAggressiveCompaction: true }
}

/** senpi `pruneToolResults`(`prePruneToolOutputsToBudget`): 결과 합이 창의 `budgetRatio`를 넘을 때만 줄인다. */
export function pruneToolResults(messages: HookMessage[], contextWindow: number, budgetRatio: number): HookMessage[] {
  const targetTokens = contextWindow * budgetRatio
  const results = messages.flatMap(toolResults)
  if (results.length === 0 || resultsTokens(results) <= targetTokens) return messages
  const firstPass = mapResults(messages, truncateResult)
  if (resultsTokens(firstPass.flatMap(toolResults)) <= targetTokens) return firstPass
  return mapResults(firstPass, reduceToMarker)
}

/** senpi `boundSummarizationInput`: 요약 입력을 창의 60%(프롬프트 몫 제외) 안으로 줄인다. */
export function boundSummarizationInput(messages: HookMessage[], contextWindow: number, promptTokens: number): HookMessage[] {
  const budget = Math.max(MIN_HISTORY_BUDGET_TOKENS, Math.floor(contextWindow * SUMMARIZATION_INPUT_BUDGET_RATIO) - promptTokens)
  const pruned = pruneSummarizationInputToBudget(messages, budget)
  if (pruned.length === 0) return messages.slice(-1)
  if (estimateTotalTokens(pruned) <= budget) return pruned
  return truncateRequestToBudget(pruned, budget) ?? pruned
}

export function pruneOldMessagesToBudget(messages: HookMessage[], targetTokens: number): HookMessage[] {
  let pruned = messages
  let total = estimateTotalTokens(pruned)
  while (total > targetTokens) {
    const boundary = lastUserIndex(pruned)
    const next = removeFirstOldToolPair(pruned, boundary) ?? removeFirstOldMessage(pruned, boundary)
    if (!next || next.messages.length === pruned.length) break
    pruned = next.messages
    total -= next.removedTokens
  }
  return pruned
}

function pruneSummarizationInputToBudget(messages: HookMessage[], targetTokens: number): HookMessage[] {
  let pruned = pruneOldMessagesToBudget(messages, targetTokens)
  let total = estimateTotalTokens(pruned)
  while (total > targetTokens) {
    const boundary = lastUserIndex(pruned)
    const index = pruned.findIndex((message, candidate) => candidate > boundary && message.role === "assistant" && toolCalls(message).length > 0)
    if (index < 0) break
    const next = removeAssistantToolPair(pruned, index)
    pruned = next.messages
    total -= next.removedTokens
  }
  return pruned
}

/** 마지막 요청 하나만으로 예산을 넘으면 그 텍스트를 잘라 맞춘다(senpi `truncateRequestToBudget`). */
function truncateRequestToBudget(messages: HookMessage[], targetTokens: number): HookMessage[] | undefined {
  const requestIndex = lastUserIndex(messages)
  const request = messages[requestIndex]
  if (request === undefined || request.role !== "user") return undefined
  const fullText = messageText(request)
  const requestTokens = estimateWireTokens(request)
  if (requestTokens <= targetTokens) return undefined
  const earlierCut = TRUNCATION_NOTE.exec(fullText)
  const text = earlierCut ? fullText.slice(0, earlierCut.index) : fullText
  const alreadyCut = earlierCut ? Number(earlierCut[1]) : 0
  if (text.length <= TRUNCATED_REQUEST_MIN_CHARS) return undefined
  const available = Math.max(0, targetTokens - (estimateTotalTokens(messages) - requestTokens))
  const textTokens = Math.max(1, estimateWireTokens(withUserText(request, text)))
  let keep = Math.min(text.length - 1, Math.max(TRUNCATED_REQUEST_MIN_CHARS, Math.floor((text.length * available) / textTokens)))
  for (;;) {
    const truncated = withUserText(request, `${text.slice(0, keep)}\n\n[... ${text.length - keep + alreadyCut} more characters truncated]`)
    if (estimateWireTokens(truncated) <= available || keep <= TRUNCATED_REQUEST_MIN_CHARS)
      return messages.map((message, index) => (index === requestIndex ? truncated : message))
    keep = Math.max(TRUNCATED_REQUEST_MIN_CHARS, Math.floor(keep * 0.8))
  }
}

function withUserText(message: HookMessage, text: string): HookMessage {
  return { ...message, content: [{ type: "text", text }] } as HookMessage
}

function truncateResult(part: ToolResultPart): ToolResultPart {
  const text = resultText(part)
  const bytes = Buffer.byteLength(text, "utf8")
  if (bytes <= PER_RESULT_TRUNCATE_THRESHOLD_BYTES || TRUNCATION_MARKER_RE.test(text)) return part
  const marker = `<truncated:${bytes} bytes original; middle elided to save context - re-run this tool with a narrower range (read offset/limit or a filtered command) to retrieve the elided content>`
  return withResultText(part, `${text.slice(0, TRUNCATION_HEAD_CHARS)}\n${marker}\n${text.slice(text.length - TRUNCATION_TAIL_CHARS)}`)
}

function reduceToMarker(part: ToolResultPart): ToolResultPart {
  const text = resultText(part)
  const marker = text.match(TRUNCATION_MARKER_RE)
  return marker && text !== marker[0] ? withResultText(part, marker[0]) : part
}

/** 결과 텍스트마다 chars/4이다(senpi `tool-truncation.ts`의 `totalTokens`). */
function resultsTokens(results: readonly ToolResultPart[]): number {
  return results.reduce((total, part) => total + Math.ceil(resultText(part).length / 4), 0)
}

function mapResults(messages: HookMessage[], map: (part: ToolResultPart) => ToolResultPart): HookMessage[] {
  return messages.map((message) => {
    if (!message.content.some((part) => part.type === "tool-result")) return message
    let changed = false
    const content = message.content.map((part) => {
      if (part.type !== "tool-result") return part
      const next = map(part)
      changed ||= next !== part
      return next
    })
    return changed ? ({ ...message, content } as HookMessage) : message
  })
}

function lastUserIndex(messages: readonly HookMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) if (messages[index]?.role === "user") return index
  return messages.length
}

type PruneStep = { readonly messages: HookMessage[]; readonly removedTokens: number }

function removeAssistantToolPair(messages: HookMessage[], assistantIndex: number): PruneStep {
  const ids = new Set(toolCalls(messages[assistantIndex]!).map((part) => part.id))
  let removedTokens = 0
  const pruned = messages.flatMap((message, index) => {
    if (index === assistantIndex) {
      removedTokens += estimateWireTokens(message)
      return []
    }
    if (message.role !== "tool" || !message.content.some((part) => ids.has(part.id))) return [message]
    const kept = message.content.filter((part) => !ids.has(part.id))
    const next = { ...message, content: kept } as HookMessage
    removedTokens += estimateWireTokens(message) - (kept.length > 0 ? estimateWireTokens(next) : 0)
    return kept.length > 0 ? [next] : []
  })
  return { messages: pruned, removedTokens }
}

function removeFirstOldToolPair(messages: HookMessage[], boundary: number): PruneStep | undefined {
  for (let index = 0; index < boundary; index++) {
    const message = messages[index]!
    if (message.role === "assistant" && toolCalls(message).length > 0) return removeAssistantToolPair(messages, index)
    if (message.role === "tool") return { messages: messages.filter((_, candidate) => candidate !== index), removedTokens: estimateWireTokens(message) }
  }
  return undefined
}

function removeFirstOldMessage(messages: HookMessage[], boundary: number): PruneStep | undefined {
  for (let index = 0; index < boundary; index++) {
    const message = messages[index]!
    if (message.role === "tool") continue
    if (message.role === "assistant" && toolCalls(message).length > 0) return removeAssistantToolPair(messages, index)
    return { messages: messages.filter((_, candidate) => candidate !== index), removedTokens: estimateWireTokens(message) }
  }
  return undefined
}
