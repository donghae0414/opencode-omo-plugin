// senpi senpi-task `category/listed-providers-only.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
// - 에이전트 선택이나 카테고리 커버리지를 호출하는 사례를 제외한다.
import { describe, expect, test } from "bun:test"

import { DEFAULT_CATEGORIES } from "../../../../src/memory/worker/category/builtins"
import { resolveAvailableCategoryNames, resolveCategory } from "../../../../src/memory/worker/category/resolver"

// 기본 체인 밖의 공급자는 사용자가 직접 지정한 경우에만 선택한다 (#9146).

type FakeModel = { readonly provider: string; readonly id: string }

function registry(models: readonly FakeModel[]) {
  return {
    getAvailable: () => models,
    find: (provider: string, modelId: string) =>
      models.find((candidate) => candidate.provider === provider && candidate.id === modelId),
  }
}

function gateway(provider: string, ids: readonly string[]): readonly FakeModel[] {
  return ids.map((id) => ({ provider, id }))
}

const OPENROUTER_ONLY = gateway("openrouter", [
  "anthropic/claude-fable-5",
  "anthropic/claude-fable-5.1",
  "anthropic/claude-opus-5.5",
  "anthropic/claude-opus-4.6",
  "anthropic/claude-sonnet-5",
  "anthropic/claude-haiku-4.5",
  "openai/gpt-6-astra",
  "openai/gpt-5.6-sol",
  "openai/gpt-5.6-terra",
  "openai/gpt-6-luna",
  "moonshotai/kimi-k3",
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.3",
  "~deepseek/deepseek-flash-latest",
  "deepseek/deepseek-v4-pro",
  "xiaomi/mimo-v2.6-pro",
  "xiaomi/mimo-v2.5-pro",
  "x-ai/grok-4.7",
])

// opengateway는 Anthropic 모델 ID에 하이픈을 쓴다.
const OPENGATEWAY_ONLY = gateway("opengateway", [
  "anthropic/claude-fable-5-1",
  "anthropic/claude-opus-5-5",
  "anthropic/claude-haiku-4-5",
  "openai/gpt-6-astra",
  "openai/gpt-5.6-sol",
  "openai/gpt-5.6-terra",
  "moonshotai/kimi-k3",
  "moonshotai/kimi-k3.1-pro",
  "z-ai/glm-5.3",
  "deepseek/deepseek-flash",
  "deepseek/deepseek-v4-pro",
])

const GATEWAY_REGISTRIES = [
  { name: "OpenRouter", models: OPENROUTER_ONLY },
  { name: "opengateway", models: OPENGATEWAY_ONLY },
] as const

const BUILTIN_CATEGORY_NAMES = Object.keys(DEFAULT_CATEGORIES).sort()

describe("builtin chains resolve only on their listed providers (#9146)", () => {
  for (const { name, models } of GATEWAY_REGISTRIES) {
    describe(`#given only ${name} is connected`, () => {
      for (const category of BUILTIN_CATEGORY_NAMES) {
        test(`#when ${category} resolves #then no ${name} model is selected`, () => {
          const result = resolveCategory(category, {}, registry(models))

          expect(result.kind).toBe("model_unavailable")
          expect(result.availableCategories).not.toContain(category)
        })
      }

      test("#when the task tool lists categories #then every builtin is hidden", () => {
        expect(resolveAvailableCategoryNames({}, registry(models))).toEqual([])
      })

    })
  }

  describe("#given a builtin hidden because only OpenRouter serves it", () => {
    test("#when it resolves #then the result names the exact gateway model to opt into", () => {
      const result = resolveCategory("writing", {}, registry(OPENROUTER_ONLY))

      expect(result).toMatchObject({
        kind: "model_unavailable",
        unlisted_provider_model: "openrouter/anthropic/claude-opus-5.5",
      })
    })

  })

  describe("#given the user pinned an OpenRouter model explicitly", () => {
    test("#when a category names it in model #then that pin is honored", () => {
      const result = resolveCategory(
        "visual-engineering",
        { categories: { "visual-engineering": { model: "openrouter/anthropic/claude-opus-5.5" } } },
        registry(OPENROUTER_ONLY),
      )

      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.provider).toBe("openrouter")
      expect(result.spec.modelId).toBe("anthropic/claude-opus-5.5")
    })

    test("#when a category names it in models[] #then that pin is honored", () => {
      const result = resolveCategory(
        "ultrabrain",
        { categories: { ultrabrain: { models: ["openrouter/openai/gpt-6-astra"] } } },
        registry(OPENROUTER_ONLY),
      )

      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.provider).toBe("openrouter")
      expect(result.spec.modelId).toBe("openai/gpt-6-astra")
      expect(
        resolveAvailableCategoryNames(
          { categories: { ultrabrain: { models: ["openrouter/openai/gpt-6-astra"] } } },
          registry(OPENROUTER_ONLY),
        ),
      ).toEqual(["ultrabrain"])
    })

  })

  describe("#given OpenRouter and a listed provider are both connected", () => {
    test("#when unspecified-high resolves #then the listed Anthropic lane wins", () => {
      const result = resolveCategory(
        "unspecified-high",
        {},
        registry([...OPENROUTER_ONLY, { provider: "anthropic", id: "claude-opus-5-5" }]),
      )

      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.provider).toBe("anthropic")
      expect(result.spec.fallback_models?.map((entry) => entry.provider) ?? []).not.toContain("openrouter")
    })

    test("#when ultrabrain resolves #then the rung's last listed provider beats the gateway's copy of the same model", () => {
      const result = resolveCategory(
        "ultrabrain",
        {},
        registry([
          ...OPENROUTER_ONLY,
          { provider: "openrouter", id: "openai/gpt-6.2-astra" },
          { provider: "opencode", id: "gpt-6.2-astra" },
        ]),
      )

      expect(result.kind).toBe("resolved")
      if (result.kind !== "resolved") throw new Error("Expected resolved")
      expect(result.spec.provider).toBe("opencode")
      expect(result.spec.modelId).toBe("gpt-6.2-astra")
    })

  })
})
