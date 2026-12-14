// senpi senpi-task `category/unspecified-low-chain.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { resolveCategory } from "../../../../src/memory/worker/category/index"

type FakeModel = {
  readonly provider: string
  readonly id: string
}

function registry(models: readonly FakeModel[]) {
  return {
    getAvailable: (): readonly FakeModel[] => models,
    find: (provider: string, modelId: string): FakeModel | undefined =>
      models.find((model) => model.provider === provider && model.id === modelId),
  }
}

const FULL_CHAIN_MODELS: readonly FakeModel[] = [
  { provider: "anthropic", id: "claude-sonnet-5-5" },
  { provider: "xiaomi", id: "mimo-v2.6-pro" },
  { provider: "xai", id: "grok-4.7" },
  { provider: "chatgpt-subscription", id: "gpt-5.6-terra" },
  { provider: "anthropic", id: "claude-sonnet-5" },
  { provider: "qwen-token-plan", id: "qwen3.8-max" },
  { provider: "deepseek", id: "deepseek-v4-pro" },
  { provider: "xiaomi", id: "mimo-v2.5-pro" },
]

describe("unspecified-low chain order", () => {
  test("#given every rung of the chain is served at once #when unspecified-low resolves #then the claude-sonnet-5-5 medium head rung wins", () => {
    // 준비 및 실행
    const result = resolveCategory("unspecified-low", {}, registry(FULL_CHAIN_MODELS))

    // 확인
    expect(result.kind).toBe("resolved")
    if (result.kind !== "resolved") throw new Error("Expected unspecified-low to resolve")
    expect(result.spec).toMatchObject({
      provider: "anthropic",
      modelId: "claude-sonnet-5-5",
      variant: "medium",
    })
  })

  test("#given the sonnet-5-5 head is absent but every later rung is served #when unspecified-low resolves #then the mimo-v2.6-pro high rung wins", () => {
    // 준비
    const models = FULL_CHAIN_MODELS.filter((model) => model.id !== "claude-sonnet-5-5")

    // 실행
    const result = resolveCategory("unspecified-low", {}, registry(models))

    // 확인
    expect(result.kind).toBe("resolved")
    if (result.kind !== "resolved") throw new Error("Expected unspecified-low to resolve")
    expect(result.spec).toMatchObject({
      provider: "xiaomi",
      modelId: "mimo-v2.6-pro",
      variant: "high",
    })
  })

  test("#given the sonnet-5-5 and mimo-v2.6-pro rungs are absent but every later rung is served #when unspecified-low resolves #then the grok-4.7 xhigh rung wins", () => {
    // 준비
    const models = FULL_CHAIN_MODELS.filter((model) => model.id !== "claude-sonnet-5-5" && model.id !== "mimo-v2.6-pro")

    // 실행
    const result = resolveCategory("unspecified-low", {}, registry(models))

    // 확인
    expect(result.kind).toBe("resolved")
    if (result.kind !== "resolved") throw new Error("Expected unspecified-low to resolve")
    expect(result.spec).toMatchObject({
      provider: "xai",
      modelId: "grok-4.7",
      variant: "xhigh",
    })
  })

  test("#given a registry that only serves the retired grok-4.6 #when unspecified-low resolves #then it is model_unavailable", () => {
    // 준비 및 실행
    const result = resolveCategory("unspecified-low", {}, registry([{ provider: "xai", id: "grok-4.6" }]))

    // 확인
    expect(result.kind).toBe("model_unavailable")
  })

  test("#given only Claude, ChatGPT and Z.ai are connected and the sonnet-5-5 head is absent #when unspecified-low resolves #then the glm-5.3 high rung wins ahead of GPT", () => {
    // 준비
    const models: readonly FakeModel[] = [
      { provider: "zai", id: "glm-5.3" },
      { provider: "chatgpt-subscription", id: "gpt-6.1-sol" },
      { provider: "chatgpt-subscription", id: "gpt-5.6-sol" },
      { provider: "anthropic-subscription", id: "claude-sonnet-5" },
    ]

    // 실행
    const result = resolveCategory("unspecified-low", {}, registry(models))

    // 확인
    expect(result.kind).toBe("resolved")
    if (result.kind !== "resolved") throw new Error("Expected unspecified-low to resolve")
    expect(result.spec).toMatchObject({ provider: "zai", modelId: "glm-5.3", variant: "high" })
  })
})
