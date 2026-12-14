// senpi omo-senpi `components/memory/session-context-resolver.ts`, `session-model-resolver.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// fork 비용 비교(`worker/fork-cost.ts`)가 읽는 부모 세션 사실이다.
// 바꾼 점: senpi 이벤트 ctx 대신 opencode `session.get`과 `session.context`(마지막 압축 뒤의 메시지)를 읽는다.
// - context token: senpi `getContextUsage().tokens`는 마지막 요청의 token 합이다. opencode에서는 마지막 assistant 메시지의
//   `tokens` 합(input, output, reasoning, cache read·write; opencode `TokenUsage.total`)이다.
// - cache 재사용: senpi `getUsageTotals().cacheRead > 0`이다. opencode에서는 assistant 메시지의 `tokens.cache.read` 합이 0보다 크다.
// - 부모 세션: senpi는 세션 파일 경로를 `--fork`에 넘긴다. opencode는 세션 id를 `-s <id> --fork`에 넘긴다.
// - agent 디렉터리: opencode 디렉터리는 `identity-runtime.ts`의 `opencodeStateDirs`이다.
import type { ReflectionSessionModel } from "./worker/resolve-model"

type AssistantTokens = {
  readonly input: number
  readonly output: number
  readonly reasoning: number
  readonly cache: { readonly read: number; readonly write: number }
}

export function resolveParentContextTokens(messages: readonly unknown[]): number | undefined {
  const tokens = [...messages].reverse().map(assistantTokens).find((item) => item !== undefined)
  if (tokens === undefined) return undefined
  const total = tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
  return total > 0 ? total : undefined
}

// A fork can only reuse the provider cache if the parent's prefix is actually being cached. The
// observable proof is the session's own usage totals: a non-zero cacheRead means the provider is
// actively caching this session's prefix, so a fork launched inside the TTL stands a chance of
// hitting it. Anything we cannot observe is reported as not cacheable rather than assumed.
export function resolveParentCacheReusable(messages: readonly unknown[]): boolean {
  return messages.reduce<number>((sum, message) => sum + (assistantTokens(message)?.cache.read ?? 0), 0) > 0
}

/** 세션의 현재 모델이다. 기본 모델을 쓰는 세션은 `model`이 없으므로 마지막 assistant 메시지의 모델이다(facts 추출기와 같은 규칙). */
export function resolveMemorySessionModel(info: unknown, messages: readonly unknown[]): ReflectionSessionModel | undefined {
  const ref = modelRef(isRecord(info) ? info.model : undefined)
    ?? [...messages].reverse().flatMap((message) => (isRecord(message) && message.type === "assistant" ? [modelRef(message.model)] : []))[0]
  return ref
}

function modelRef(value: unknown): ReflectionSessionModel | undefined {
  if (!isRecord(value) || typeof value.providerID !== "string" || value.providerID.length === 0) return undefined
  if (typeof value.id !== "string" || value.id.length === 0) return undefined
  return {
    provider: value.providerID,
    id: value.id,
    ...(typeof value.variant === "string" && value.variant.length > 0 ? { thinking: value.variant } : {}),
  }
}

function assistantTokens(message: unknown): AssistantTokens | undefined {
  if (!isRecord(message) || message.type !== "assistant" || !isRecord(message.tokens)) return undefined
  const tokens = message.tokens
  const cache = isRecord(tokens.cache) ? tokens.cache : {}
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0)
  return {
    input: number(tokens.input),
    output: number(tokens.output),
    reasoning: number(tokens.reasoning),
    cache: { read: number(cache.read), write: number(cache.write) },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
