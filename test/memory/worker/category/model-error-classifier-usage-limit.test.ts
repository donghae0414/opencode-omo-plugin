// senpi model-core `model-error-classifier-usage-limit.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 빠진 런타임 재시도 함수를 호출하는 검사를 뺀다.
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - `shouldRetryError` 대신 그 함수가 호출하는 `isRetryableModelError`를 가져온다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"
import { isRetryableModelError as shouldRetryError } from "../../../../src/memory/worker/category/model-error-classifier"
import { classifyRuntimeFallbackError } from "../../../../src/memory/worker/category/runtime-fallback-error-classifier"

describe("model-error-classifier usage and quota limits", () => {
  test("#given a context-limit or rejected-credential message #when classified #then it is not read as a usage limit", () => {
    // 조건
    const errors = [
      { message: "prompt is too long: context limit reached for this model" },
      { statusCode: 401, message: "Unauthorized" },
    ]

    // 실행
    const results = errors.map((error) => [shouldRetryError(error), classifyRuntimeFallbackError(error)])

    // 결과
    expect(results).toEqual([
      [false, undefined],
      [false, undefined],
    ])
  })
})
