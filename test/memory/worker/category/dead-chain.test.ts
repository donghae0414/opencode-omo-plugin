// senpi senpi-task `category/dead-chain.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { CATEGORY_FALLBACK_CHAINS } from "../../../../src/memory/worker/category/fallback-chains"
import { resolveCategory } from "../../../../src/memory/worker/category/index"

type FakeModel = {
  readonly provider: string
  readonly id: string
}

function model(provider: string, id: string): FakeModel {
  return { provider, id }
}

function registry(models: readonly FakeModel[]) {
  return {
    getAvailable: () => models,
    find: (provider: string, modelId: string) =>
      models.find((candidate) => candidate.provider === provider && candidate.id === modelId),
  }
}

const OPUS_ONLY = registry([model("omo-mock", "mock-parent"), model("anthropic", "claude-opus-5-5")])

describe("dead-chain category disabling", () => {
  describe("#given a builtin category whose chain has no resolvable rung", () => {
    test("#when spawned #then it fails model_unavailable with attempted_chain and missing_providers", () => {
      // 준비 및 실행
      const result = resolveCategory("quick", {}, OPUS_ONLY)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      if (result.kind !== "model_unavailable") throw new Error("Expected model_unavailable")
      expect(result.attempted_chain).toEqual(CATEGORY_FALLBACK_CHAINS.quick)
      expect(result.missing_providers).toEqual([
        "chatgpt-subscription",
        "openai",
        "anthropic-subscription",
        "anthropic-api",
        "github-copilot",
        "deepseek",
        "qwen-token-plan",
        "alibaba-token-plan",
        "bailian-coding-plan",
        "opencode-go",
        "xai",
        "zai",
        "zai-coding-cn",
        "xiaomi",
      ])
    })

    test("#when the gated category list is computed #then the dead-chain builtin is excluded", () => {
      // 준비 및 실행
      const result = resolveCategory("quick", {}, OPUS_ONLY)

      // 확인
      expect(result.availableCategories).not.toContain("quick")
    })

    test("#when other builtins still have a live rung #then they stay listed", () => {
      // 준비 및 실행
      const result = resolveCategory("quick", {}, OPUS_ONLY)

      // 확인
      expect(result.availableCategories).toContain("visual-engineering")
      expect(result.availableCategories).toContain("unspecified-high")
    })

    test("#when a gated builtin's chain is also dead #then the gate failure carries the chain details", () => {
      // 준비 및 실행
      const result = resolveCategory("architect", {}, OPUS_ONLY)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      if (result.kind !== "model_unavailable") throw new Error("Expected model_unavailable")
      expect(result.attempted_chain).toEqual(CATEGORY_FALLBACK_CHAINS.architect)
      expect(result.missing_providers).toContain("anthropic-api")
      expect(result.missing_providers).not.toContain("anthropic")
    })
  })

  describe("#given a registry with one kimi-coding model", () => {
    test("#when a chain rung needs the kimi transform #then the transformed id keeps the category alive", () => {
      // 준비
      const models = registry([model("kimi-coding", "k3.1-pro")])

      // 실행
      const result = resolveCategory("unspecified-high", {}, models)

      // 확인
      expect(result.kind).toBe("resolved")
      expect(result.availableCategories).toContain("unspecified-high")
      expect(result.availableCategories).not.toContain("quick")
    })
  })

  describe("#given a Copilot-only registry whose Claude ids use the engine's dotted spelling", () => {
    test("#when the quick chain's copilot rung is claude-haiku-5-5 medium #then the transformed id keeps the category alive", () => {
      // 준비
      const copilotOnly = registry([model("github-copilot", "claude-haiku-5.5")])

      // 실행
      const result = resolveCategory("quick", {}, copilotOnly)

      // 확인
      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.provider).toBe("github-copilot")
      expect(result.spec.modelId).toBe("claude-haiku-5.5")
      expect(result.spec.variant).toBe("medium")
      expect(result.availableCategories).toContain("quick")
    })
  })

  describe("#given a registry without any of writing's Claude models", () => {
    test("#when writing resolves #then it is unavailable and unlisted instead of borrowing another family", () => {
      // 준비
      const models = registry([model("chatgpt-subscription", "gpt-6-sol"), model("openai", "gpt-5.6-sol")])

      // 실행
      const result = resolveCategory("writing", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain("writing")
    })

    test("#when only Claude Fable 5.1 is connected #then writing is unavailable because Fable is no longer a writing rung", () => {
      // 준비
      const models = registry([model("anthropic", "claude-fable-5-1"), model("github-copilot", "claude-fable-5.1")])

      // 실행
      const result = resolveCategory("writing", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain("writing")
    })

    test("#when Copilot serves its dotted Opus 5.5 id #then writing resolves on it", () => {
      // 준비
      const models = registry([model("github-copilot", "claude-opus-5.5")])

      // 실행
      const result = resolveCategory("writing", {}, models)

      // 확인
      expect(result.kind).toBe("resolved")
    })
  })

  describe("#given a gateway-prefixed registry id", () => {
    test("#when the gateway is not a rung provider #then its copy keeps the chain dead", () => {
      // 준비
      const models = registry([model("vercel", "openai/gpt-6.2-astra")])

      // 실행
      const result = resolveCategory("deep", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain("deep")
    })
  })

  describe("#given a user-configured category with an explicit model", () => {
    test("#when the builtin chain is dead #then the category is never gated and still resolves", () => {
      // 준비
      const models = registry([model("omo-mock", "mock-parent")])

      // 실행
      const result = resolveCategory("quick", { categories: { quick: { model: "omo-mock/mock-parent" } } }, models)

      // 확인
      expect(result.kind).toBe("resolved")
      expect(result.availableCategories).toContain("quick")
    })

    test("#when the explicit model is missing #then the failure is a plain miss without chain details", () => {
      // 준비
      const models = registry([model("omo-mock", "mock-parent")])

      // 실행
      const result = resolveCategory("quick", { categories: { quick: { model: "omo-mock/absent" } } }, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      if (result.kind !== "model_unavailable") throw new Error("Expected model_unavailable")
      expect(result.attempted_chain).toBeUndefined()
      expect(result.availableCategories).toContain("quick")
    })
  })

  describe("#given disabled and unknown targets", () => {
    test("#when the category is disabled #then the result still returns the gated list", () => {
      // 준비 및 실행
      const result = resolveCategory("quick", { categories: { quick: { disable: true } } }, OPUS_ONLY)

      // 확인
      expect(result.kind).toBe("disabled")
      expect(result.availableCategories).toContain("quick")
      expect(result.availableCategories).toContain("visual-engineering")
      expect(result.availableCategories).not.toContain("deep")
    })

    test("#when the category is unknown #then the result still returns the gated list", () => {
      // 준비 및 실행
      const result = resolveCategory("nope", {}, OPUS_ONLY)

      // 확인
      expect(result.kind).toBe("not_found")
      expect(result.availableCategories).toContain("visual-engineering")
      expect(result.availableCategories).not.toContain("quick")
      expect(result.availableCategories).not.toContain("deep")
    })
  })
})
