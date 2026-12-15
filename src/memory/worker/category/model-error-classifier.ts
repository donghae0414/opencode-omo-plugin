// senpi model-core `model-error-classifier.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - `isRetryableModelError`가 사용하지 않는 함수와 가져오기를 뺀다.
// - 주석을 한국어로 쓴다.
import { classifyRuntimeFallbackError, isTerminalQuotaError } from "./runtime-fallback-error-classifier"

/**
 * 대체 모델로 다시 시도할 오류 이름이다.
 * 이 오류가 발생하면 현재 실행을 멈춘다.
 */
const RETRYABLE_ERROR_NAMES = new Set([
  "providermodelnotfounderror",
  "ratelimiterror",
  "modelunavailableerror",
  "providerconnectionerror",
  "authenticationerror",
])

/**
 * 다시 시도하지 않을 오류 이름이다.
 * 보통 사용자가 일으킨 오류이거나 모델을 바꾸지 않고 고칠 수 있는 오류다.
 */
const NON_RETRYABLE_ERROR_NAMES = new Set([
  "messageabortederror",
  "permissiondeniederror",
  "contextlengtherror",
  "timeouterror",
  "validationerror",
  "syntaxerror",
  "usererror",
])

/**
 * 알려진 오류 이름이 없어도 다시 시도할 메시지 패턴이다.
 */
const RETRYABLE_MESSAGE_PATTERNS = [
  "rate_limit",
  "rate limit",
  "usage_limit_reached",
  "usage limit has been reached",
  "quota",
  "all credentials for model",
  "cooling down",
  "exhausted your capacity",
  "not found",
  "unavailable",
  "insufficient",
  "too many requests",
  "over limit",
  "overloaded",
  "bad gateway",
  "bad request",
  "unknown provider",
  "provider not found",
  "model_not_supported",
  "model not supported",
  "model is not supported",
  "connection error",
  "network error",
  "timeout",
  "service unavailable",
  "internal_server_error",
  "free usage",
  "usage exceeded",
  "credit",
  "balance",
  "temporarily unavailable",
  "try again",
  "请稍后重试",
  "503",
  "502",
  "504",
  "429",
  "529",
  "selected provider is forbidden",
  "provider is forbidden",
  // 다시 시도할 중국어 메시지 패턴이다. 예: Zhipu.
  "频率限制", // 요청 빈도 제한
  "请求过于频繁", // 요청 수 초과
  "暂时不可用", // 일시적으로 사용할 수 없음
  "服务不可用", // 서비스를 사용할 수 없음
  "server_error",
  "an error occurred while processing",
  "upstream request failed",
  // 인증에 실패하면 현재 공급자 대신 다른 공급자로 다시 시도한다.
  // `authenticationerror`와 Claude Code OAuth 같은 브리지가 일반 API 오류로 보고하는 메시지를 처리한다(#9320).
  // 메시지가 "401 Unauthorized"뿐이면 다시 시도하지 않는다.
  "failed to authenticate",
  "authentication failed",
  "oauth session expired",
]

const AUTO_RETRY_GATE_PATTERNS = ["rate limit", "cooling down", "credentials for model"]

function hasProviderAutoRetrySignal(message: string): boolean {
  if (!message.includes("retrying in")) {
    return false
  }
  return AUTO_RETRY_GATE_PATTERNS.some((pattern) => message.includes(pattern))
}

export interface ErrorInfo {
  name?: string
  message?: string
  /** 공급자 응답의 HTTP 상태 코드다. 예: 요청 빈도 제한은 429다. */
  statusCode?: number
}

/**
 * 대체 모델로 다시 시도할 오류인지 확인한다.
 * 오류 이름이나 메시지 패턴에 맞으면 `true`를 반환한다.
 */
export function isRetryableModelError(error: ErrorInfo): boolean {
  const errorNameLower = error.name?.toLowerCase()
  if (errorNameLower !== undefined && NON_RETRYABLE_ERROR_NAMES.has(errorNameLower)) {
    return false
  }

  // 사용량, 할당량, 결제 한도에 도달하면 다음 모델로 넘어간다.
  // 공급자가 영구 한도로 표시한 할당량만 재시도를 멈춘다.
  if (isTerminalQuotaError(error)) {
    return false
  }
  if (classifyRuntimeFallbackError(error) === "quota_exceeded") {
    return true
  }

  if (errorNameLower !== undefined && RETRYABLE_ERROR_NAMES.has(errorNameLower)) {
    return true
  }

  const msg = error.message?.toLowerCase() ?? ""

  if (hasProviderAutoRetrySignal(msg)) {
    return true
  }

  // 메시지 형식이나 언어와 관계없이 HTTP 상태 코드로 요청 빈도 제한을 찾는다.
  // 런타임 대체 설정과 같은 코드를 사용한다. 영구 클라이언트 오류인 400은 제외한다.
  if (error.statusCode != null && (error.statusCode === 429 || error.statusCode === 503 || error.statusCode === 529)) {
    return true
  }

  return RETRYABLE_MESSAGE_PATTERNS.some((pattern) => msg.includes(pattern))
}
