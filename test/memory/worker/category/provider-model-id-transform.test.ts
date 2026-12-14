// senpi model-core `provider-model-id-transform.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { transformModelForProvider } from "../../../../src/memory/worker/category/provider-model-id-transform"

describe("provider model id transform", () => {
  test("transforms kimi models for kimi coding providers", () => {
    // 준비
    const provider = "kimi-coding"

    // 실행
    const transformed = transformModelForProvider(provider, "kimi-k3")
    const transformed256k = transformModelForProvider(provider, "kimi-k3-256k")

    // 확인
    expect(transformed).toBe("k3")
    expect(transformed256k).toBe("k3-256k")
    expect(transformModelForProvider(provider, "kimi-k3.1-pro")).toBe("k3.1-pro")
    expect(transformModelForProvider(provider, "kimi-k3.1-pro-highspeed")).toBe("k3.1-pro-highspeed")
  })

  test("passes through unrelated models unchanged", () => {
    // 준비
    const provider = "kimi-for-coding"

    // 실행
    const transformed = transformModelForProvider(provider, "gpt-5.6-luna-fast")

    // 확인
    expect(transformed).toBe("gpt-5.6-luna-fast")
  })

  test("keeps antigravity-gemini-3.1-pro ids out of the -preview rewrite (#8499)", () => {
    // 준비
    const scenarios = [
      { provider: "google", model: "antigravity-gemini-3.1-pro" },
      { provider: "google", model: "google/antigravity-gemini-3.1-pro" },
      { provider: "github-copilot", model: "antigravity-gemini-3.1-pro" },
      { provider: "vercel", model: "google/antigravity-gemini-3.1-pro" },
    ] as const

    for (const scenario of scenarios) {
      // 실행
      const transformed = transformModelForProvider(scenario.provider, scenario.model)

      // 확인
      expect(transformed).toBe(scenario.model)
    }
  })

  test("still rewrites plain gemini-3.1-pro to the -preview id", () => {
    // 준비
    const scenarios = [
      { provider: "google", model: "gemini-3.1-pro", expected: "gemini-3.1-pro-preview" },
      { provider: "github-copilot", model: "gemini-3.1-pro", expected: "gemini-3.1-pro-preview" },
      { provider: "vercel", model: "google/gemini-3.1-pro", expected: "google/gemini-3.1-pro-preview" },
      { provider: "google", model: "gemini-3.1-pro-preview", expected: "gemini-3.1-pro-preview" },
    ] as const

    for (const scenario of scenarios) {
      // 실행
      const transformed = transformModelForProvider(scenario.provider, scenario.model)

      // 확인
      expect(transformed).toBe(scenario.expected)
    }
  })
})
