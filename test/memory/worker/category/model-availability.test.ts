// senpi model-core `model-availability.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { fuzzyMatchModel } from "../../../../src/memory/worker/category/model-availability"

describe("fuzzyMatchModel", () => {
  test("#given kimi dash and dot variants #when matching #then normalizes the version separator symmetrically", () => {
    const available = new Set(["moonshot/kimi-k2-6"])
    const result = fuzzyMatchModel("kimi-k2.6", available, ["moonshot"])
    expect(result).toBe("moonshot/kimi-k2-6")
  })

  test("#given glm dash and dot variants #when matching #then normalizes the version separator symmetrically", () => {
    const available = new Set(["zai/glm-5.1"])
    const result = fuzzyMatchModel("glm-5-1", available, ["zai"])
    expect(result).toBe("zai/glm-5.1")
  })

  test("#given gpt dash and dot variants #when matching #then normalizes the version separator symmetrically", () => {
    const available = new Set(["openai/gpt-5-4"])
    const result = fuzzyMatchModel("gpt-5.4", available, ["openai"])
    expect(result).toBe("openai/gpt-5-4")
  })

  test("#given two providers with the same exact model id #when the rung lists both #then the rung's provider order decides, not provider name length", () => {
    const available = new Set(["opencode/claude-opus-5", "anthropic-subscription/claude-opus-5"])

    expect(fuzzyMatchModel("claude-opus-5", available, ["anthropic-subscription", "opencode"])).toBe(
      "anthropic-subscription/claude-opus-5",
    )
    expect(fuzzyMatchModel("claude-opus-5", available, ["opencode", "anthropic-subscription"])).toBe(
      "opencode/claude-opus-5",
    )
  })

  test("#given two providers with the same exact model id #when no provider list is given #then the longer provider name is not penalized", () => {
    const available = new Set(["anthropic-subscription/claude-opus-5", "opencode/claude-opus-5"])

    expect(fuzzyMatchModel("claude-opus-5", available)).toBe("anthropic-subscription/claude-opus-5")
  })

  test("#given substring matches with different model ids #when tie-breaking #then the shortest MODEL id wins even behind a longer provider name", () => {
    const available = new Set(["opencode/claude-opus-5-2025", "anthropic-subscription/claude-opus-5"])

    expect(fuzzyMatchModel("claude-opus", available)).toBe("anthropic-subscription/claude-opus-5")
  })
})
