// senpi omo-senpi `components/memory/facts-oversized-budget.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 모델 대신 해석된 contextWindow와 maxTokens만 받는다. 프롬프트는 동일하다.
// - memory-core 의존성이 있는 경우 실제 모듈에서 가져온다.
import { loadFactsPersona } from "../core/facts/assets/assets"
import { serializeFactsPayload } from "../core/facts/payload-cap"
import type { FactsPayload } from "../core/facts/extraction"

import { FACTS_RECORD_TOOL_NAME, factsRecordContract } from "./facts-record-tool"

// A bounded exception for one indivisible entry; ordinary batching stays at 128 KiB.
export const FACTS_OVERSIZED_BYTES = 512 * 1024
export const FACTS_OUTPUT_TOKENS = 4096
export const FACTS_REQUEST_LIMIT = 8
export const FACTS_RECORD_BYTES = 128 * 1024
export const FACTS_RECORD_LIMIT = 256
const CONTEXT_FRAMING_RESERVE = 8192

export type FactsModelCapacity = { readonly contextWindow: number; readonly maxTokens: number }

export function factsPrompt(payloadText: string): string {
  return `Extract durable facts from this payload and record each accepted fact with ${FACTS_RECORD_TOOL_NAME}.\n\n${payloadText}`
}

export function factsContextFits(context: unknown, model: FactsModelCapacity): boolean {
  return (
    Number.isSafeInteger(model.contextWindow) &&
    model.contextWindow > 0 &&
    Number.isSafeInteger(model.maxTokens) &&
    model.maxTokens > 0 &&
    // UTF-8 bytes conservatively overestimate text tokens, including escaped JSON and tool schemas.
    Buffer.byteLength(JSON.stringify(context), "utf8") +
      Math.min(FACTS_OUTPUT_TOKENS, model.maxTokens) +
      CONTEXT_FRAMING_RESERVE <=
      model.contextWindow
  )
}

export function admitOversizedFacts(payload: FactsPayload, model: { readonly contextWindow?: number; readonly maxTokens?: number } | undefined): boolean {
  if (
    payload.entries.length !== 1 ||
    model === undefined ||
    typeof model.contextWindow !== "number" ||
    typeof model.maxTokens !== "number"
  )
    return false
  const text = serializeFactsPayload(payload)
  return (
    Buffer.byteLength(text, "utf8") <= FACTS_OVERSIZED_BYTES &&
    factsContextFits(
      {
        systemPrompt: loadFactsPersona(),
        messages: [{ role: "user", content: [{ type: "text", text: factsPrompt(text) }] }],
        tools: [factsRecordContract],
      },
      { contextWindow: model.contextWindow, maxTokens: model.maxTokens },
    )
  )
}
