import { isContextOverflowMessage } from "./category/context-overflow"
import { isRetryableModelError } from "./category/model-error-classifier"

export type ModelMissResult = {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

export type RetryableModelMiss =
  | { readonly kind: "model_not_visible"; readonly id: string }
  | { readonly kind: "auth_missing"; readonly provider: string }
  | { readonly kind: "context_overflow"; readonly detail: string }
  | { readonly kind: "provider_unavailable"; readonly detail: string }

// opencode-omo-plugin: senpi `-p`는 "Model ... not found"와 "No API key found for ..."를 출력한다. `opencode run --format json`은 stdout에
// JSON 줄을 출력하고, 모델을 모를 때와 인증이 없을 때 모두 같은 줄을 낸다(opencode 2.5.1 실측, exit 1):
// `{"type":"error",...,"error":{"type":"provider.no-route","message":"Model unavailable: <provider>/<model>"}}`.
// 그래서 그 줄을 model_not_visible로 본다(omo에서 두 경우 모두 다음 단으로 간다). 다른 error 줄의 message는 omo가 자식의 첫 실패 줄을
// 읽는 것처럼 provider 실패 내용으로 읽는다.
const MODEL_NOT_FOUND_PATTERN = /^Model unavailable: (\S+)$/
const NO_ROUTE_ERROR_TYPE = "provider.no-route"
const HTTP_STATUS_PATTERN = /(?:^|\s)(\d{3})\s*:/
const PROVIDER_DETAIL_MAX_CHARS = 200

export function classifyRetryableModelMiss(result: ModelMissResult): RetryableModelMiss | undefined {
  if (result.timedOut || result.code === 0) return undefined
  const error = firstErrorEvent(result.stdout)
  const model = error?.type === NO_ROUTE_ERROR_TYPE ? MODEL_NOT_FOUND_PATTERN.exec(error.message)?.[1] : undefined
  if (model !== undefined) return { kind: "model_not_visible", id: model }
  const detail = error === undefined ? providerFailureDetail(result) : error.message.slice(0, PROVIDER_DETAIL_MAX_CHARS)
  if (detail === undefined) return undefined
  if (isContextOverflowMessage(detail)) return { kind: "context_overflow", detail }
  // A provider-side outage or a spent usage/quota limit says nothing about THIS model being wrong,
  // so the reflection chain moves to the next candidate instead of recording a dead run. The shared
  // classifier owns the pattern table; only a quota the provider marks as terminal stays a stop.
  const statusCode = Number.parseInt(HTTP_STATUS_PATTERN.exec(detail)?.[1] ?? "", 10)
  return isRetryableModelError({
    message: detail,
    ...(Number.isNaN(statusCode) ? {} : { statusCode }),
  })
    ? { kind: "provider_unavailable", detail }
    : undefined
}

/**
 * A notice the process prints about itself rather than about the request: a runtime reporting on its
 * own host (Bun on win32 prints `child reaper unavailable under Bun on win32: ...` once per terminated
 * worker thread, before anything the child says), or any line that announces itself with a log-level
 * prefix (`note:`, `info:`, `warning:`, ...). It is never the provider's answer, so it can never make a
 * child look like a provider outage (#9553).
 */
const ADVISORY =
  /\bunder (?:Bun|Node(?:\.js)?|Deno)\b|^(?:\[[^\]]*\]\s*)?(?:note|notice|info|hint|debug|warn|warning)\s*:/i

/**
 * The child's failure line: the first line that is not an advisory. senpi prints the fatal provider
 * error first and exits, so that line decides even when a stack (`Error: ...`) follows it.
 */
function providerFailureDetail(result: ModelMissResult): string | undefined {
  for (const stream of [result.stderr, result.stdout]) {
    const line = stream
      .split("\n")
      .map((entry) => entry.trim())
      .find((entry) => entry.length > 0 && !ADVISORY.test(entry))
    if (line !== undefined) return line.slice(0, PROVIDER_DETAIL_MAX_CHARS)
  }
  return undefined
}

/** `opencode run --format json`의 첫 `error` 줄이다. */
function firstErrorEvent(stdout: string): { readonly type?: string; readonly message: string } | undefined {
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue
    try {
      const event: unknown = JSON.parse(line)
      if (!isRecord(event) || event.type !== "error" || !isRecord(event.error)) continue
      const message = event.error.message
      if (typeof message !== "string" || message.length === 0) continue
      return { ...(typeof event.error.type === "string" ? { type: event.error.type } : {}), message }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function isRetryableModelMiss(result: ModelMissResult): boolean {
  return classifyRetryableModelMiss(result) !== undefined
}
