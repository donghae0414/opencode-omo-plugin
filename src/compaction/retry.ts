// senpi `packages/ai/src/utils/retry.ts`(c9c559e711)의 오류 분류(`classifyErrorMessage`), 지연(`retryDelayMs`), 재시도 루프
// (`retryTransientCall`)와 builtin/compaction/summarization-retry.ts의 요약 재시도 정책을 옮겼다. 패턴과 값은 원본과 같다.
// 수정: 원본 분류의 구조화 진단(SIWC 진단, HTTP 상태 필드)은 opencode 오류에 없으므로 메시지 텍스트 규칙만 옮겼다. 재시도 루프의
// 콜백과 abort 신호는 이 플러그인의 요약 경로가 쓰지 않아 뺐다.

const FORWARDED_EMPTY_RESPONSE_ERROR = "Model returned an empty response after streaming thinking"
const FORWARDED_EMPTY_TOOL_USE_ERROR = "Model returned tool_use without a tool call after streaming thinking"
const PROVIDER_REQUEST_ID_MARKER = "request id:"
const REQUEST_ID_SEGMENT = /request id: [^\s,;)]+/gi
const GOOGLE_PLAN_RATE_LIMIT_MARKER = "Per-minute limit on the Google AI Ultra plan"
const ANTHROPIC_THIRD_PARTY_BILLING_MARKER = "Third-party apps now draw from your extra usage"

const QUOTA_EXHAUSTION_PATTERNS = [
  "GoUsageLimitError",
  "FreeUsageLimitError",
  "Monthly usage limit reached",
  "available balance",
  "insufficient_quota",
  "out of budget",
  "quota exceeded",
  "billing",
  "credits_required",
  "credits are required",
  "usage_limit_reached",
  "usage_not_included",
  "usage limit has been reached",
  escapeRegExp(ANTHROPIC_THIRD_PARTY_BILLING_MARKER),
  "Monthly Google AI Ultra plan allowance reached",
] as const

const NON_QUOTA_NON_RETRYABLE_PATTERNS = [
  "invalid request: tools\\.",
  "invalid request: functions\\.",
  "tools\\.[^ ]*function\\.parameters",
  "tools\\.\\d+\\.function\\.parameters",
  "invalid tool schema",
  "does not support disabled thinking",
  "thinking\\.type\\.disabled\\W{0,3}is not supported",
  "(?:is not|are not) (?:supported|available) on the Google AI Ultra plan",
  "subscription_sharing_usage_limit_exceeded",
] as const

const QUOTA_EXHAUSTION_PATTERN = pattern(QUOTA_EXHAUSTION_PATTERNS)
const STRONG_QUOTA_EXHAUSTION_PATTERN = pattern(QUOTA_EXHAUSTION_PATTERNS.filter((item) => item !== "billing"))
const TRANSIENT_SERVER_SIGNAL_PATTERN = /(?:^|[^0-9])(?:500|502|503|504|520|522|524)(?:[^0-9]|$)|"type"\s*:\s*"server_error"/i
const NON_QUOTA_NON_RETRYABLE_PATTERN = pattern(NON_QUOTA_NON_RETRYABLE_PATTERNS)
const NON_RETRYABLE_PROVIDER_ERROR_PATTERN = pattern([...QUOTA_EXHAUSTION_PATTERNS, ...NON_QUOTA_NON_RETRYABLE_PATTERNS])
const MISTRAL_HTTP_STATUS_PREFIX = /^(?:Error:\s*)?Mistral API error \(([45]\d{2})\):/i
const HTTP_STATUS_IN_MESSAGE = /(?:^(?:Error:\s*)?|\b(?:HTTP|status|returned)\s+)([45]\d{2})(?=\s|[),:]|$)/i
const HTTP_408_REASON_PHRASE = /\b408\s+Request\s+Timeout\b/gi

const RETRYABLE_PROVIDER_ERROR_PATTERN = pattern([
  "Credential store is busy: lock",
  "overloaded",
  "currently experiencing high demand",
  "rate.?limit",
  "too many requests",
  "429",
  "500",
  "502",
  "503",
  "504",
  "520",
  "522",
  "524",
  "service.?unavailable",
  "server.?error",
  "internal.?error",
  "provider.?returned.?error",
  "exceeded request buffer limit while retrying upstream",
  "network.?error",
  "connection.?error",
  "connection.?refused",
  "connection.?lost",
  "other side closed",
  "fetch failed",
  "getaddrinfo",
  "ENOTFOUND",
  "EAI_AGAIN",
  "upstream.?connect",
  "upstream.?unavailable",
  "reset before headers",
  "socket hang up",
  "socket connection was closed",
  "timed? out",
  "timeout",
  "terminated",
  "ECONNRESET",
  "websocket.?closed",
  "websocket.?error",
  "ended without",
  "stream ended before message_stop",
  "stream ended before a terminal response event",
  "http2 request did not get a response",
  "retry delay",
  "you can retry your request",
  "try your request again",
  "please retry your request",
  "the model request was rejected\\.\\s*check the request and try again\\.?",
  "was found without a corresponding `",
  "must not contain streaming index",
  escapeRegExp(FORWARDED_EMPTY_RESPONSE_ERROR),
  escapeRegExp(FORWARDED_EMPTY_TOOL_USE_ERROR),
  "ResourceExhausted",
  '"type"\\s*:\\s*"forbidden"\\s*,\\s*"message"\\s*:\\s*"Request not allowed\\.?"',
  '"message"\\s*:\\s*"Request not allowed\\.?"\\s*,\\s*"type"\\s*:\\s*"forbidden"',
  "Lock file is already being held",
  "subscription_sharing_usage_unavailable",
  "subscription_sharing_user_unavailable",
])

/** senpi `DEFAULT_SUMMARIZATION_RETRY_POLICY`이다: 재시도 3번, 첫 지연 1초. */
export const SUMMARIZATION_RETRY_POLICY = { maxRetries: 3, baseDelayMs: 1_000 } as const
const DEFAULT_MAX_AGENT_RETRY_DELAY_MS = 60_000
/** senpi `DEFAULT_SUMMARIZATION_MAX_DURATION_MS`이다. 요약 시도 하나가 세션을 잡을 수 있는 기본 시간이다. */
export const SUMMARIZATION_ATTEMPT_BUDGET_MS = 120_000

export function isRetryableErrorMessage(errorMessage: string): boolean {
  const text = errorMessage.replace(REQUEST_ID_SEGMENT, PROVIDER_REQUEST_ID_MARKER)
  if (text.includes(GOOGLE_PLAN_RATE_LIMIT_MARKER)) return true
  if (NON_RETRYABLE_PROVIDER_ERROR_PATTERN.test(text) &&
    (isQuotaExhaustion(text) || NON_QUOTA_NON_RETRYABLE_PATTERN.test(text) || !TRANSIENT_SERVER_SIGNAL_PATTERN.test(text))) return false
  const status = MISTRAL_HTTP_STATUS_PREFIX.exec(text)?.[1] ?? HTTP_STATUS_IN_MESSAGE.exec(text)?.[1]
  const without408Reason = text.replace(HTTP_408_REASON_PHRASE, "")
  if (status === "408" || (status === undefined && without408Reason !== text)) return true
  return RETRYABLE_PROVIDER_ERROR_PATTERN.test(without408Reason)
}

/** 시도마다의 지연이다: `baseDelayMs * 2^(attempt-1)`에 ±10% 흔들림을 주고 60초에서 자른다. */
export function retryDelayMs(attempt: number, random: () => number = Math.random): number {
  const scheduled = SUMMARIZATION_RETRY_POLICY.baseDelayMs * 2 ** Math.max(0, attempt - 1)
  const sample = Math.min(1, Math.max(0, random()))
  return Math.min(Math.round(scheduled * (0.9 + sample * 0.2)), DEFAULT_MAX_AGENT_RETRY_DELAY_MS)
}

/** 재시도는 한 시도 예산의 절반 안에서만 시작한다(senpi `allowSummarizationRetry`). */
export function allowSummarizationRetry(elapsedMs: number, attemptBudgetMs: number = SUMMARIZATION_ATTEMPT_BUDGET_MS): boolean {
  return elapsedMs < attemptBudgetMs / 2
}

/** senpi `retryTransientCall`이다. `isRetryable`이 참인 실패만 정책의 횟수만큼 다시 부른다. */
export async function retryTransientCall<T>(
  produce: () => Promise<T>,
  isRetryable: (error: unknown) => boolean,
  sleep: (ms: number) => Promise<void>,
  random: () => number = Math.random,
): Promise<T> {
  for (let attempt = 0; ; ) {
    try {
      return await produce()
    } catch (error) {
      if (attempt >= SUMMARIZATION_RETRY_POLICY.maxRetries || !isRetryable(error)) throw error
      attempt++
      await sleep(retryDelayMs(attempt, random))
    }
  }
}

function isQuotaExhaustion(text: string): boolean {
  if (!QUOTA_EXHAUSTION_PATTERN.test(text)) return false
  return STRONG_QUOTA_EXHAUSTION_PATTERN.test(text) || !TRANSIENT_SERVER_SIGNAL_PATTERN.test(text)
}

function pattern(patterns: readonly string[]): RegExp {
  return new RegExp(patterns.join("|"), "i")
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
