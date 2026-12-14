// senpi omo-config-core `models/excluded-models.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { excludedModelPattern, isExcludedModel } from "../../../../src/memory/worker/category/excluded-models"

describe("excludedModelPattern", () => {
  test("#given a bare model id #when matching #then it keeps that model out on every provider", () => {
    // 준비
    const patterns = ["claude-fable-5-1"]

    // 실행 및 확인
    expect(excludedModelPattern("anthropic/claude-fable-5-1", patterns)).toBe("claude-fable-5-1")
    expect(excludedModelPattern("github-copilot/claude-fable-5-1", patterns)).toBe("claude-fable-5-1")
    expect(isExcludedModel("anthropic/claude-opus-5-5", patterns)).toBe(false)
  })

  test("#given a provider-scoped entry #when matching #then only that provider's copy is kept out", () => {
    // 준비
    const patterns = ["opencode/claude-fable-5-1"]

    // 실행 및 확인
    expect(isExcludedModel("opencode/claude-fable-5-1", patterns)).toBe(true)
    expect(isExcludedModel("anthropic/claude-fable-5-1", patterns)).toBe(false)
  })

  test("#given a wildcard entry #when matching #then every build of the family matches, ignoring case", () => {
    // 준비
    const patterns = ["Claude-Fable-*"]

    // 실행 및 확인
    expect(isExcludedModel("anthropic/claude-fable-5-1", patterns)).toBe(true)
    expect(isExcludedModel("anthropic-subscription/claude-fable-5", patterns)).toBe(true)
    expect(isExcludedModel("anthropic/claude-opus-5-5", patterns)).toBe(false)
  })

  test("#given a gateway id that nests a provider #when matching #then a bare entry and a provider-scoped entry both match its tail", () => {
    // 준비
    const nested = "openrouter/anthropic/claude-fable-5-1"

    // 실행 및 확인
    expect(isExcludedModel(nested, ["claude-fable-*"])).toBe(true)
    expect(isExcludedModel(nested, ["anthropic/claude-fable-5-1"])).toBe(true)
    expect(isExcludedModel(nested, ["openrouter/anthropic/claude-fable-5-1"])).toBe(true)
    expect(isExcludedModel(nested, ["openrouter/claude-fable-5-1"])).toBe(false)
    expect(isExcludedModel(nested, ["anthropic"])).toBe(false)
  })

  test("#given regex metacharacters and blank entries #when matching #then they are literal and inert", () => {
    // 준비
    const patterns = ["  ", "gpt-6.1-sol"]

    // 실행 및 확인
    expect(isExcludedModel("openai/gpt-6.1-sol", patterns)).toBe(true)
    expect(isExcludedModel("openai/gpt-6x1-sol", patterns)).toBe(false)
    expect(isExcludedModel("openai/gpt-6.1-sol", undefined)).toBe(false)
  })
})
