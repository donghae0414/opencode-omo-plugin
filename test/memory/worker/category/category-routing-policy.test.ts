// senpi senpi-task `category/category-routing-policy.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { CATEGORY_FALLBACK_CHAINS } from "../../../../src/memory/worker/category/fallback-chains"
import { DEFAULT_CATEGORIES } from "../../../../src/memory/worker/category/index"

describe("Senpi category routing policy", () => {
  test("uses the requested primary model and effort for routed categories", () => {
    // 준비 및 실행
    const routing = {
      visualEngineering: DEFAULT_CATEGORIES["visual-engineering"],
      quick: DEFAULT_CATEGORIES["quick"],
      unspecifiedHigh: DEFAULT_CATEGORIES["unspecified-high"],
      unspecifiedLow: DEFAULT_CATEGORIES["unspecified-low"],
    }

    // 확인
    expect(routing).toEqual({
      visualEngineering: { model: "google/gemini-4-argon", variant: "low" },
      quick: { model: "chatgpt-subscription/gpt-6-luna-fast", variant: "low" },
      unspecifiedHigh: { model: "anthropic/claude-opus-5-5", variant: "medium" },
      unspecifiedLow: { model: "anthropic/claude-sonnet-5-5", variant: "medium" },
    })
  })

  test("unspecified-low fallback chain is claude-sonnet-5-5 medium first and excludes luna", () => {
    // 준비 및 실행
    const chain = CATEGORY_FALLBACK_CHAINS["unspecified-low"]

    // 확인
    expect(chain.map((entry) => entry.model)).not.toContain("gpt-5.6-luna")
    expect(chain).toEqual([
      {
        providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
        model: "claude-sonnet-5-5",
        variant: "medium",
      },
      {
        providers: ["xiaomi", "opencode-go"],
        model: "mimo-v2.6-pro",
        variant: "high",
      },
      {
        providers: ["xai", "github-copilot", "opencode-go"],
        model: "grok-4.7",
        variant: "xhigh",
      },
      {
        providers: ["zai", "zai-coding-cn", "opencode-go"],
        model: "glm-5.3",
        variant: "high",
      },
      {
        providers: ["chatgpt-subscription", "openai"],
        model: "gpt-6.2-sol",
        variant: "medium",
      },
      {
        providers: ["chatgpt-subscription", "openai"],
        model: "gpt-6.1-sol",
        variant: "medium",
      },
      {
        providers: ["chatgpt-subscription", "openai", "github-copilot", "opencode"],
        model: "gpt-5.6-sol",
        variant: "medium",
      },
      {
        providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
        model: "claude-sonnet-5",
        variant: "low",
      },
      {
        providers: ["qwen-token-plan", "qwen-token-plan-cn"],
        model: "qwen3.8-max",
        variant: "xhigh",
      },
      {
        providers: ["alibaba-token-plan", "alibaba-token-plan-cn"],
        model: "qwen3.8-max",
        variant: "high",
      },
      {
        providers: ["deepseek", "opencode-go"],
        model: "deepseek-v4-pro",
        variant: "max",
      },
      {
        providers: ["xiaomi", "opencode-go"],
        model: "mimo-v2.5-pro",
        variant: "high",
      },
    ])
  })
})
