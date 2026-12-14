// senpi model-core `reasoning-level.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
// - 이식하지 않은 `normalizeReasoning`과 `clampReasoningLevel` 사례를 제외한다.
import { describe, expect, test } from "bun:test"
import { splitReasoningSuffix } from "../../../../src/memory/worker/category/reasoning-level"

describe("reasoning-level", () => {
  test("given provider suffix when split then it extracts reasoning level", () => {
    expect(splitReasoningSuffix("anthropic/claude:high")).toEqual({ base: "anthropic/claude", level: "high" })
  })

  test("given max suffix without provider prefix when split then it stays attached", () => {
    expect(splitReasoningSuffix("model:max")).toEqual({ base: "model:max" })
  })

  test("given max suffix with provider prefix when split then it extracts the suffix", () => {
    expect(splitReasoningSuffix("anthropic/claude:max")).toEqual({ base: "anthropic/claude", level: "max" })
  })

  test("given max suffix without provider prefix when allowMaxSuffix then it extracts the suffix", () => {
    expect(splitReasoningSuffix("gpt-5.6-sol:max", { allowMaxSuffix: true })).toEqual({
      base: "gpt-5.6-sol",
      level: "max",
    })
  })

  test("given max suffix without provider prefix and no option when split then it stays attached", () => {
    expect(splitReasoningSuffix("gpt-5.6-sol:max")).toEqual({ base: "gpt-5.6-sol:max" })
  })
})
