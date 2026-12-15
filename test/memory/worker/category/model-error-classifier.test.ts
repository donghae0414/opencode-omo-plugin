// senpi model-core `model-error-classifier.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - `selectFallbackProvider` 검사와 캐시 설정을 뺀다.
// - `shouldRetryError` 대신 그 함수가 호출하는 `isRetryableModelError`를 가져온다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"
import { isRetryableModelError, isRetryableModelError as shouldRetryError } from "../../../../src/memory/worker/category/model-error-classifier"

describe("model-error-classifier", () => {
  test("treats overloaded retry messages as retryable", () => {
    // 조건
    const error = { message: "Provider is overloaded" }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("treats cooling-down auto-retry messages as retryable", () => {
    // 조건
    const error = {
      message: "All credentials for model claude-opus-4-7-thinking are cooling down [retrying in ~5 days attempt #1]",
    }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("treats provider usage limit reached message as retryable fallback signal", () => {
    // 조건
    const error = { message: "usage limit has been reached for your account" }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("treats 'bad request' message as retryable (GitHub Copilot rolling update)", () => {
    // 조건
    const error = { message: "400 Bad Request" }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("treats 'bad request' lowercase as retryable", () => {
    // 조건
    const error = { message: "bad request: model temporarily unavailable" }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("treats localized transient provider messages as retryable", () => {
    // 조건
    const errors = [{ message: "请求过于频繁，请稍后重试" }, { message: "服务暂时不可用" }, { message: "触发频率限制" }]

    // 실행
    const results = errors.map((error) => shouldRetryError(error))

    // 결과
    expect(results).toEqual([true, true, true])
  })

  test("treats HTTP 429 rate limit message as retryable", () => {
    // 조건
    const error = { message: "429 Too Many Requests: rate limit reached" }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("treats forbidden provider message as retryable", () => {
    // 조건
    const error = { message: "Forbidden: Selected provider is forbidden" }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("does not treat unrelated forbidden messages as retryable", () => {
    // 조건
    const error = { message: "EACCES: forbidden write to /etc/hosts" }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(false)
  })

  test("does not treat unrelated 403 messages as retryable", () => {
    // 조건
    const error = { message: "Tool returned HTTP 403 for the requested URL" }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(false)
  })

  test("GLM 429 rate limit with statusCode and Chinese message triggers fallback (statusCode check)", () => {
    // 조건
    const error = { statusCode: 429, message: "请求频率过高" }

    // 실행
    const result = isRetryableModelError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("GLM 429 rate limit with statusCode and no message at all triggers fallback", () => {
    // 조건
    const error = { statusCode: 429 }

    // 실행
    const result = isRetryableModelError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("GLM 503 service unavailable with statusCode triggers fallback", () => {
    // 조건
    const error = { statusCode: 503, message: "Service Unavailable" }

    // 실행
    const result = isRetryableModelError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("GLM 529 overloaded with statusCode triggers fallback", () => {
    // 조건
    const error = { statusCode: 529 }

    // 실행
    const result = isRetryableModelError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("HTTP 400 with statusCode does NOT trigger fallback via statusCode alone (400 excluded)", () => {
    // 조건: 메시지가 재시도 패턴과 일치하지 않는다.
    const error = { statusCode: 400, message: "Invalid parameter: model_name" }

    // 실행
    const result = isRetryableModelError(error)

    // 결과
    expect(result).toBe(false)
  })

  test("HTTP 401 with statusCode does NOT trigger fallback (not a rate limit)", () => {
    // 조건
    const error = { statusCode: 401, message: "Unauthorized" }

    // 실행
    const result = isRetryableModelError(error)

    // 결과
    expect(result).toBe(false)
  })

  test("an authentication failure reported as a generic API error moves to the next fallback (#9320)", () => {
    // 조건
    const errors = [
      {
        name: "AI_APICallError",
        message:
          "Claude Code returned an error result: Failed to authenticate: OAuth session expired and could not be refreshed",
      },
      { name: "APIError", message: "Authentication failed for provider anthropic" },
    ]

    // 실행
    const results = errors.map((error) => isRetryableModelError(error))

    // 결과
    expect(results).toEqual([true, true])
  })

  test("rate limit message without statusCode still works (backward compat)", () => {
    // 조건
    const error = { message: "rate limit reached for requests" }

    // 실행
    const result = isRetryableModelError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("treats OpenAI streaming server_error envelopes as retryable (issue #3799)", () => {
    // 조건: OpenAI가 스트림 중에 오류 유형을 `server_error`로 보고한다.
    const error = {
      name: undefined,
      message: '{"error":{"type":"server_error","message":"server_error"}}',
    }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("treats the OpenAI prose 'An error occurred while processing' message as retryable (issue #3799)", () => {
    // 조건: OpenAI가 스트림 오류를 일반 메시지로 보고한다.
    const error = {
      name: undefined,
      message: "An error occurred while processing your request. Please try again later.",
    }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })

  test("treats 'upstream request failed' provider error as retryable (issue #6313)", () => {
    // 조건
    const error = { message: "Error from provider (Console Go): Upstream request failed" }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })
})
