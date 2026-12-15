// senpi senpi-task `category/gating.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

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

const MODELS_THE_PRE_GATING_CHAINS_WOULD_HAVE_ACCEPTED = [
  model("google", "gemini-3.1-pro"),
  model("anthropic", "claude-opus-5-5"),
  model("opencode-go", "glm-5.2"),
  model("kimi-coding", "k3"),
] as const

describe("category activation gating", () => {
  describe("#given a builtin category gated on claude-fable-5-1", () => {
    test("#when the registry offers only cross-family models #then architect is unavailable and never falls back", () => {
      // 준비
      const models = registry(MODELS_THE_PRE_GATING_CHAINS_WOULD_HAVE_ACCEPTED)

      // 실행
      const result = resolveCategory("architect", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      if (result.kind !== "model_unavailable") throw new Error("Expected model_unavailable")
      expect(result.attemptedModel).toBe("anthropic/claude-fable-5-2")
      expect(result.availableCategories).not.toContain("architect")
    })

    test("#when the registry offers claude-fable-5-1 #then architect resolves at xhigh", () => {
      // 준비
      const models = registry([
        ...MODELS_THE_PRE_GATING_CHAINS_WOULD_HAVE_ACCEPTED,
        model("anthropic", "claude-fable-5-1"),
      ])

      // 실행
      const result = resolveCategory("architect", {}, models)

      // 확인
      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.provider).toBe("anthropic")
      expect(result.spec.modelId).toBe("claude-fable-5-1")
      expect(result.spec.variant).toBe("xhigh")
      expect(result.availableCategories).toContain("architect")
    })

    test("#when only Copilot carries claude-fable-5.1 under its dotted engine id #then the gate is satisfied and architect resolves on the copilot rung", () => {
      // 준비
      const models = registry([model("github-copilot", "claude-fable-5.1")])

      // 실행
      const result = resolveCategory("architect", {}, models)

      // 확인
      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.provider).toBe("github-copilot")
      expect(result.spec.modelId).toBe("claude-fable-5.1")
      expect(result.spec.variant).toBe("xhigh")
      expect(result.availableCategories).toContain("architect")
    })

    test("#when the registry offers gpt-6-sol alone #then deep is unavailable, because GPT-6 Sol is not a deep model", () => {
      // 준비
      const models = registry([model("openai", "gpt-6-sol")])

      // 실행
      const result = resolveCategory("deep", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain("deep")
    })

    test("#when the gate model is absent but omo.json configures the category #then the explicit entry bypasses the gate", () => {
      // 준비
      const models = registry([model("kimi-coding", "k3")])

      // 실행
      const result = resolveCategory("architect", { categories: { architect: { model: "kimi-coding/k3" } } }, models)

      // 확인
      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.modelId).toBe("k3")
    })

    test("#when the gate model is absent and omo.json only sets a description #then the gate is bypassed and the category stays listed", () => {
      // 준비
      const models = registry([model("anthropic", "claude-opus-5-5")])

      // 실행
      const result = resolveCategory(
        "architect",
        { categories: { architect: { description: "House architecture consultant" } } },
        models,
      )

      // 확인
      expect(result.availableCategories).toContain("architect")
    })
  })

  describe("#given ultrabrain gated on gpt-6.2-astra alone", () => {
    test("#when the registry offers only cross-family models #then ultrabrain is unavailable and never falls back", () => {
      // 준비
      const models = registry(MODELS_THE_PRE_GATING_CHAINS_WOULD_HAVE_ACCEPTED)

      // 실행
      const result = resolveCategory("ultrabrain", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      if (result.kind !== "model_unavailable") throw new Error("Expected model_unavailable")
      expect(result.attemptedModel).toBe("chatgpt-subscription/gpt-6.2-astra")
      expect(result.availableCategories).not.toContain("ultrabrain")
    })

    test("#when the registry offers gpt-6.2-astra on the API lane #then ultrabrain resolves on it at max", () => {
      // 준비
      const models = registry([model("openai", "gpt-6.2-astra")])

      // 실행
      const result = resolveCategory("ultrabrain", {}, models)

      // 확인
      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.provider).toBe("openai")
      expect(result.spec.modelId).toBe("gpt-6.2-astra")
      expect(result.spec.variant).toBe("max")
      expect(result.availableCategories).toContain("ultrabrain")
    })

    test.each([
      ["older Astra", model("openai", "gpt-6-astra")],
      ["the Fast tier", model("chatgpt-subscription", "gpt-6.2-astra-fast")],
      ["GPT-5.6 Sol", model("openai", "gpt-5.6-sol")],
      ["GPT-6.2 Sol", model("chatgpt-subscription", "gpt-6.2-sol")],
      ["Copilot's GPT-6 Astra", model("github-copilot", "gpt-6-astra")],
      ["Copilot's GPT-6.2 Astra", model("github-copilot", "gpt-6.2-astra")],
    ])("#when the registry offers only %s #then ultrabrain is unavailable", (_label, offered) => {
      // 준비
      const models = registry([offered])

      // 실행
      const result = resolveCategory("ultrabrain", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain("ultrabrain")
    })
  })

  describe("#given deep, gated on its single-rung Astra model", () => {
    test("#when the registry offers only cross-family models #then deep is unavailable and never falls back", () => {
      // 준비
      const models = registry(MODELS_THE_PRE_GATING_CHAINS_WOULD_HAVE_ACCEPTED)

      // 실행
      const result = resolveCategory("deep", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain("deep")
    })

    test("#when the registry offers gpt-6.2-astra alone #then deep resolves at medium", () => {
      // 준비
      const models = registry([model("openai", "gpt-6.2-astra")])

      // 실행
      const result = resolveCategory("deep", {}, models)

      // 확인
      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.provider).toBe("openai")
      expect(result.spec.modelId).toBe("gpt-6.2-astra")
      expect(result.spec.variant).toBe("medium")
      expect(result.availableCategories).toContain("deep")
    })

    test("#when the registry offers gpt-6.2-sol alone #then deep stays unavailable", () => {
      expect(resolveCategory("deep", {}, registry([model("openai", "gpt-6.2-sol")])).kind).toBe("model_unavailable")
    })

    test("#when the gate model is absent but omo.json configures the category #then the explicit entry bypasses the gate", () => {
      // 준비
      const models = registry([model("anthropic", "claude-opus-5-5")])

      // 실행
      const result = resolveCategory("deep", { categories: { deep: { model: "anthropic/claude-opus-5-5" } } }, models)

      // 확인
      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.modelId).toBe("claude-opus-5-5")
    })
  })

  describe("#given a retargeted fallback fixture", () => {
    test("#when visual-engineering resolves on a kimi-only registry #then it is a REAL chain fallback, not a primary hit", () => {
      // 준비
      const models = registry([model("kimi-coding", "k3.1-pro")])

      // 실행
      const result = resolveCategory("visual-engineering", {}, models)

      // 확인
      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.modelSelection.matchedFallback).toBe(true)
      expect(result.spec.variant).toBe("max")
    })

    test("#when artistry resolves on a fable-only registry #then it is a PRIMARY hit, which is why it cannot prove fallback", () => {
      // 준비
      const models = registry([model("anthropic", "claude-fable-5-2")])

      // 실행
      const result = resolveCategory("artistry", {}, models)

      // 확인
      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.modelSelection.matchedFallback).toBe(false)
    })
  })

  describe("#given a registry model whose last path segment collides with a gate model", () => {
    test("#when architect resolves #then an unrelated vendor model must not open the fable gate", () => {
      // 준비
      const models = registry([model("custom", "unrelated/claude-fable-5-1")])

      // 실행
      const result = resolveCategory("architect", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain("architect")
    })

    test("#when deep resolves #then an unrelated vendor model must not open the astra gate", () => {
      // 준비
      const models = registry([model("custom", "unrelated/gpt-6.2-astra")])

      // 실행
      const result = resolveCategory("deep", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain("deep")
    })

    test("#when ultrabrain resolves #then an unrelated vendor model must not open the astra gate", () => {
      // 준비
      const models = registry([model("custom", "unrelated/gpt-6.2-astra")])

      // 실행
      const result = resolveCategory("ultrabrain", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain("ultrabrain")
    })

    test("#when only an unlisted gateway re-publishes the gate model #then the gate stays closed", () => {
      // 준비
      const models = registry([model("vercel", "openai/gpt-6.2-astra")])

      // 실행
      const result = resolveCategory("ultrabrain", {}, models)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain("ultrabrain")
    })
  })

  describe("#given an ungated builtin category", () => {
    test("#when the registry offers only a chain rung #then the pre-gating fallback behavior is unchanged", () => {
      // 준비
      const models = registry([model("chatgpt-subscription", "gpt-6-luna-fast")])

      // 실행
      const result = resolveCategory("quick", {}, models)

      // 확인
      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.modelId).toBe("gpt-6-luna-fast")
      expect(result.availableCategories).toContain("quick")
    })

    test("#when a gated category is unmet #then other categories stay listed as available", () => {
      // 준비
      const models = registry([model("chatgpt-subscription", "gpt-6-luna-fast")])

      // 실행
      const result = resolveCategory("quick", {}, models)

      // 확인
      expect(result.availableCategories).not.toContain("architect")
      expect(result.availableCategories).not.toContain("ultrabrain")
      expect(result.availableCategories).not.toContain("deep")
      expect(result.availableCategories).toContain("quick")
    })
  })
})
