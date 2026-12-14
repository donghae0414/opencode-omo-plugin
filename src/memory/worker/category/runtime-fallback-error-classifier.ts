// senpi model-core `runtime-fallback-error-classifier.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - `classifyRuntimeFallbackError`와 `isTerminalQuotaError`가 사용하지 않는 코드를 뺀다.
// - 주석을 한국어로 쓴다.
import {
  getRuntimeFallbackErrorMessage,
  getRuntimeFallbackErrorName,
} from "./runtime-fallback-error-shape"

export type RuntimeFallbackErrorType =
  "missing_api_key" | "invalid_api_key" | "model_not_found" | "quota_exceeded" | "context_overflow" | "abort"

type UnknownRecord = Readonly<Record<string, unknown>>

function isLocalizedQuotaExhaustionMessage(message: string): boolean {
  return (
    (/预扣费额度失败/i.test(message) && /用户剩余额度/i.test(message)) ||
    (/用户剩余额度/i.test(message) && /需要预扣费额度/i.test(message))
  )
}

function isUnknownRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null
}

function getUnknownProperty(value: unknown, key: string): unknown {
  if (!isUnknownRecord(value)) return undefined
  try {
    return value[key]
  } catch (cause) {
    // 입력의 Proxy 트랩이 속성 읽기 중에 오류를 던져도 이 함수 밖으로 전달하지 않는다.
    if (!(cause instanceof Error)) {
      void cause
    }
    return undefined
  }
}

function getDetailErrorType(error: unknown): string | undefined {
  const data = getUnknownProperty(error, "data")
  const detail = getUnknownProperty(error, "detail") ?? getUnknownProperty(data, "detail") ?? error
  const detailError = getUnknownProperty(detail, "error") ?? detail
  const type = getUnknownProperty(detailError, "type") ?? getUnknownProperty(detail, "type")
  return typeof type === "string" ? type.toLowerCase() : undefined
}

function isTerminalQuotaMessage(message: string): boolean {
  if (/\bnon[-\s]+terminal\s+quota\b/i.test(message) || /\bnon[-\s]+terminal\s+billing\s+limit\b/i.test(message)) {
    return false
  }
  return (
    /\bterminal\s+quota\b/i.test(message) ||
    /\bterminal\s+billing\s+limit\b/i.test(message) ||
    /\bhard\s+billing\s+limit\b/i.test(message)
  )
}

/** 공급자가 영구 할당량으로 표시하면 재설정되지 않으므로 다시 시도하지 않는다. */
export function isTerminalQuotaError(error: unknown): boolean {
  return (
    getDetailErrorType(error) === "terminal_quota_exhausted" ||
    isTerminalQuotaMessage(getRuntimeFallbackErrorMessage(error))
  )
}

export function classifyRuntimeFallbackError(error: unknown): RuntimeFallbackErrorType | undefined {
  if (isTerminalQuotaError(error)) {
    return "abort"
  }

  const message = getRuntimeFallbackErrorMessage(error)

  const errorName = getRuntimeFallbackErrorName(error)?.toLowerCase().replace(/[_-]/g, "")

  if (errorName?.includes("messageabortederror") || errorName?.includes("aborterror")) {
    return "abort"
  }

  if (errorName === "contextoverflowerror") {
    return "context_overflow"
  }

  if (
    errorName?.includes("ailoadapikeyerror") ||
    errorName?.includes("loadapi") ||
    (/api.?key.?is.?missing/i.test(message) && /environment variable/i.test(message))
  ) {
    return "missing_api_key"
  }

  if (/api.?key/i.test(message) && /must be a string/i.test(message)) {
    return "invalid_api_key"
  }

  if (
    errorName?.includes("providermodelnotfounderror") ||
    errorName?.includes("modelnotfounderror") ||
    (errorName?.includes("unknownerror") && /model\s+not\s+found/i.test(message))
  ) {
    return "model_not_found"
  }

  if (
    errorName?.includes("quotaexceeded") ||
    errorName?.includes("insufficientquota") ||
    errorName?.includes("billingerror") ||
    errorName?.includes("resourceexhausted") ||
    errorName?.includes("insufficientcredits") ||
    errorName?.includes("usagelimit") ||
    /quota.?exceeded/i.test(message) ||
    /exceeded.*quota/i.test(message) ||
    /quota\b.*\breset/i.test(message) ||
    /usage\s*quota/i.test(message) ||
    /subscription.?(?:quota|limit)/i.test(message) ||
    /insufficient.?(?:quota|balance|funds?|credits?)/i.test(message) ||
    /credits?\s+exhausted/i.test(message) ||
    /\b(?:session|weekly|monthly|daily|hourly|\d+[-\s]hour|plan|call)\s+limit\b/i.test(message) ||
    /\bhit\s+your\b[^.]*\blimit\b/i.test(message) ||
    /\bin\s+arrears\b/i.test(message) ||
    /\brecharge\s+and\s+try\b/i.test(message) ||
    /billing.?(?:hard.?)?limit/i.test(message) ||
    /exhausted\s+your\s+capacity/i.test(message) ||
    /resource.?exhausted/i.test(message) ||
    /\bcapacity_limit\b/i.test(message) ||
    /out\s+of\s+credits?/i.test(message) ||
    /payment.?required/i.test(message) ||
    /usage\s+limit/i.test(message) ||
    /credit\s+balance.*too\s+low/i.test(message) ||
    /limit\s+exhausted/i.test(message) ||
    /使用上限/.test(message) ||
    /用量上限/.test(message) ||
    /达到.*限制/.test(message) ||
    /额度.*不足/.test(message) ||
    /余额.*不足/.test(message) ||
    /已耗尽/.test(message) ||
    isLocalizedQuotaExhaustionMessage(message)
  ) {
    return "quota_exceeded"
  }

  return undefined
}
