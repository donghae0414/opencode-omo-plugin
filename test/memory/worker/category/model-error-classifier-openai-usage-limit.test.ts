// senpi model-core `model-error-classifier-openai-usage-limit.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - `shouldRetryError` 대신 그 함수가 호출하는 `isRetryableModelError`를 가져온다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"
import { isRetryableModelError as shouldRetryError } from "../../../../src/memory/worker/category/model-error-classifier"

describe("model-error-classifier OpenAI usage_limit_reached", () => {
  test("treats OpenAI usage_limit_reached response bodies as retryable provider exhaustion", () => {
    // 조건
    const error = {
      name: "AI_APICallError",
      message: '{"error":{"type":"usage_limit_reached","message":"The usage limit has been reached"}}',
    }

    // 실행
    const result = shouldRetryError(error)

    // 결과
    expect(result).toBe(true)
  })
})
