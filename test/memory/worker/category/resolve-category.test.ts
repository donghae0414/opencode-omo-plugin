// senpi senpi-task `category/resolve-category.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
// allow: SIZE_OK — 원본의 회귀 사례를 한 파일에 유지한다.
import { describe, expect, test } from "bun:test"

import { BUILTIN_CATEGORY_DEFAULTS, BUILTIN_CATEGORY_REQUIRES_MODEL, resolveCategory } from "../../../../src/memory/worker/category/index"

type FakeModel = {
  readonly provider: string
  readonly id: string
}

type FakeRegistry = {
  readonly getAvailable: () => readonly FakeModel[]
  readonly find: (provider: string, modelId: string) => FakeModel | undefined
}

function model(provider: string, id: string): FakeModel {
  return { provider, id }
}

function registry(models: readonly FakeModel[]): FakeRegistry {
  return {
    getAvailable: () => models,
    find: (provider, modelId) =>
      models.find((candidate) => candidate.provider === provider && candidate.id === modelId),
  }
}

function expectResolved(
  result: ReturnType<typeof resolveCategory<FakeModel>>,
): Extract<typeof result, { readonly kind: "resolved" }> {
  if (result.kind !== "resolved") {
    throw new Error(`Expected resolved category, got ${result.kind}`)
  }
  return result
}

const gpt56CategoryCases = [
  {
    category: "unspecified-low",
    modelId: "gpt-5.6-sol",
    nativeVariant: "medium",
    mixedWinner: { provider: "github-copilot", modelId: "gpt-5.6-sol", variant: "medium" },
    copilotVariant: "medium",
    copilotFallbackEntry: {
      providers: ["chatgpt-subscription", "openai", "github-copilot", "opencode"] as string[],
      model: "gpt-5.6-sol",
      variant: "medium",
    },
  },
] as const

describe("resolveCategory", () => {
  test("#given a builtin category and omo overlay #when resolved #then user config wins and prompt text is appended", () => {
    // 준비
    const models = registry([model("anthropic", "claude-opus-4-7")])

    // 실행
    const result = resolveCategory(
      "ultrabrain",
      {
        categories: {
          ultrabrain: {
            model: "anthropic/claude-opus-4-7",
            variant: "max",
            prompt_append: "fixture-overlay",
          },
        },
      },
      models,
    )

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.provider).toBe("anthropic")
    expect(resolved.spec.modelId).toBe("claude-opus-4-7")
    expect(resolved.spec.variant).toBe("max")
    expect(resolved.spec.prompt_append).not.toBe("fixture-overlay")
    expect(resolved.spec.prompt_append).toEndWith("\n\nfixture-overlay")
  })

  test("#given a disabled omo category overlay #when resolved #then a disabled result explains the reason", () => {
    // 준비
    const models = registry([model("openai", "gpt-5.5")])

    // 실행
    const result = resolveCategory("ultrabrain", { categories: { ultrabrain: { disable: true } } }, models)

    // 확인
    expect(result.kind).toBe("disabled")
    if (result.kind !== "disabled") throw new Error("Expected disabled result")
    expect(result.reason).toContain("disabled")
    expect(result.availableCategories).toContain("ultrabrain")
  })

  test("#given primary model is unavailable and omo fallback exists #when resolved #then delegate-core fallback reaches the registry model", () => {
    // 준비
    const models = registry([model("google", "gemini-3.1-pro")])

    // 실행
    const result = resolveCategory(
      "ultrabrain",
      { categories: { ultrabrain: { fallback_models: ["google/gemini-3.1-pro high"] } } },
      models,
    )

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.provider).toBe("google")
    expect(resolved.spec.modelId).toBe("gemini-3.1-pro")
    expect(resolved.spec.variant).toBe("high")
    expect(resolved.modelSelection.matchedFallback).toBe(true)
  })

  test("#given configured runtime fallback preserves requested and resolved models #when resolved #then the ordered runtime chain is retained", () => {
    // 준비
    const models = registry([model("vendor-b", "fallback-model"), model("vendor-c", "final-model")])

    // 실행
    const result = resolveCategory(
      "quick",
      {
        categories: {
          quick: {
            model: "vendor-a/primary-model",
            fallback_models: ["vendor-b/fallback-model", "vendor-c/final-model"],
          },
        },
      },
      models,
    )

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.provider).toBe("vendor-b")
    expect(resolved.spec.modelId).toBe("fallback-model")
    expect(resolved.spec).toMatchObject({
      requested_model: {
        source: "category",
        provider: "vendor-a",
        model_id: "primary-model",
        display: "vendor-a/primary-model",
      },
      fallback_models: [
        {
          source: "category",
          provider: "vendor-c",
          model_id: "final-model",
          display: "vendor-c/final-model",
        },
      ],
    })
  })

  test("#given a canonical models chain with per-entry reasoning #when resolved #then the canonical chain and reasoning reach the resolved model", () => {
    // 준비
    const models = registry([model("vendor-a", "primary-model"), model("vendor-b", "fallback-model")])

    // 실행
    const result = resolveCategory(
      "quick",
      {
        categories: {
          quick: {
            models: [
              { model: "vendor-a/primary-model", reasoning: "high" },
              { model: "vendor-b/fallback-model", reasoning: "off" },
            ],
          },
        },
      },
      models,
    )

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.provider).toBe("vendor-a")
    expect(resolved.spec.modelId).toBe("primary-model")
    expect(resolved.spec.reasoningEffort).toBe("high")
    expect(resolved.spec.fallback_models?.[0]?.model_id).toBe("fallback-model")
  })

  test("#given a canonical models chain plus a conflicting legacy fallback_models #when resolved #then canonical models wins", () => {
    // 준비
    const models = registry([model("vendor-a", "primary-model")])

    // 실행
    const result = resolveCategory(
      "quick",
      {
        categories: {
          quick: {
            models: [{ model: "vendor-a/primary-model", reasoning: "high" }],
            model: "vendor-z/legacy-primary",
            fallback_models: ["vendor-z/legacy-fallback"],
          },
        },
      },
      models,
    )

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.provider).toBe("vendor-a")
    expect(resolved.spec.modelId).toBe("primary-model")
  })

  test("#given a simple category with canonical reasoning and no chain #when resolved #then the canonical thinking level reaches the resolved model", () => {
    // 준비
    const models = registry([model("vendor-a", "solo-model")])

    // 실행
    const result = resolveCategory(
      "deep",
      { categories: { deep: { model: "vendor-a/solo-model", reasoning: "medium" } } },
      models,
    )

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.modelId).toBe("solo-model")
    expect(resolved.spec.reasoningEffort).toBe("medium")
  })

  test("#given quick primary is unavailable and the deepseek rung is available #when resolved #then delegate-core fallback chain reaches deepseek-flash", () => {
    // 준비
    const models = registry([model("deepseek", "deepseek-flash")])

    // 실행
    const result = resolveCategory("quick", {}, models)

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.provider).toBe("deepseek")
    expect(resolved.spec.modelId).toBe("deepseek-flash")
    expect(resolved.spec.variant).toBe("off")
    expect(resolved.modelSelection.matchedFallback).toBe(true)
    expect(resolved.modelSelection.fallbackEntry).toEqual({
      providers: ["deepseek"],
      model: "deepseek-flash",
      variant: "off",
    })
  })

  test("#given writing's Opus 5.5 default is unavailable and Opus 4.6 is available #when resolved #then the Opus 4.6 rung is selected at max", () => {
    // 준비
    const models = registry([model("anthropic", "claude-fable-5-1"), model("anthropic", "claude-opus-4-6")])

    // 실행
    const result = resolveCategory("writing", {}, models)

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.provider).toBe("anthropic")
    expect(resolved.spec.modelId).toBe("claude-opus-4-6")
    expect(resolved.spec.variant).toBe("max")
    expect(resolved.modelSelection.matchedFallback).toBe(true)
    expect(resolved.modelSelection.fallbackEntry).toEqual({
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: "claude-opus-4-6",
      variant: "max",
    })
  })

  test("#given only writing's last rung is available #when resolved #then Opus 4.6 is selected at max", () => {
    // 준비
    const models = registry([model("anthropic", "claude-opus-4-6")])

    // 실행
    const result = resolveCategory("writing", {}, models)

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.provider).toBe("anthropic")
    expect(resolved.spec.modelId).toBe("claude-opus-4-6")
    expect(resolved.spec.variant).toBe("max")
    expect(resolved.modelSelection.matchedFallback).toBe(true)
    expect(resolved.modelSelection.fallbackEntry).toEqual({
      providers: ["anthropic-subscription", "anthropic", "anthropic-api", "github-copilot", "opencode"],
      model: "claude-opus-4-6",
      variant: "max",
    })
  })

  test("#given visual-engineering primary models are unavailable and Kimi K3.1 Pro is available #when resolved #then delegate-core fallback chain preserves the max variant", () => {
    // 준비
    const models = registry([model("opencode-go", "kimi-k3.1-pro")])

    // 실행
    const result = resolveCategory("visual-engineering", {}, models)

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.provider).toBe("opencode-go")
    expect(resolved.spec.modelId).toBe("kimi-k3.1-pro")
    expect(resolved.spec.variant).toBe("max")
    expect(resolved.modelSelection.matchedFallback).toBe(true)
    expect(resolved.modelSelection.fallbackEntry).toEqual({
      providers: ["kimi-coding", "kimi-for-coding", "moonshotai", "opencode-go"],
      model: "kimi-k3.1-pro",
      variant: "max",
    })
  })

  test("#given only an unlisted Vercel gateway re-publishing the GPT models #when deep categories resolve #then none resolves on it", () => {
    for (const { category, modelId } of gpt56CategoryCases) {
      const result = resolveCategory(category, {}, registry([model("vercel", `openai/${modelId}`)]))

      expect(result.kind).toBe("model_unavailable")
    }
  })

  test("#given an unlisted Vercel gateway and Copilot GPT models #when deep categories resolve #then the listed Copilot rung wins", () => {
    for (const { category, modelId, mixedWinner } of gpt56CategoryCases) {
      const gatewayModelId = `openai/${modelId}`
      const models = registry([model("github-copilot", modelId), model("vercel", gatewayModelId)])
      const result = expectResolved(resolveCategory(category, {}, models))

      expect(result.spec.provider).toBe(mixedWinner.provider)
      expect(result.spec.modelId).toBe(mixedWinner.modelId)
      expect(result.spec.variant).toBe(mixedWinner.variant)
      expect(result.modelSelection.fallbackEntry?.model).toBe(modelId)
    }
  })

  test("#given only Copilot GPT models #when deep categories resolve #then each uses its copilot rung", () => {
    for (const { category, modelId, copilotVariant, copilotFallbackEntry } of gpt56CategoryCases) {
      const result = expectResolved(resolveCategory(category, {}, registry([model("github-copilot", modelId)])))

      expect(result.spec.provider).toBe("github-copilot")
      expect(result.spec.modelId).toBe(modelId)
      expect(result.spec.variant).toBe(copilotVariant)
      expect(result.modelSelection.fallbackEntry).toEqual(copilotFallbackEntry)
    }
  })

  test("#given GPT-5.6 is unavailable #when deep resolves with Copilot GPT-5.5 #then the retired rung is not selected", () => {
    const result = resolveCategory("deep", {}, registry([model("github-copilot", "gpt-5.5")]))

    expect(result.kind).toBe("model_unavailable")
  })

  test("#given selected model is absent from registry #when resolved #then unavailable result names attempted and available models", () => {
    // 준비
    const models = registry([model("anthropic", "claude-sonnet-4-6")])

    // 실행
    const result = resolveCategory("quick", { categories: { quick: { model: "openai/not-installed" } } }, models)

    // 확인
    expect(result.kind).toBe("model_unavailable")
    if (result.kind !== "model_unavailable") throw new Error("Expected unavailable result")
    expect(result.category).toBe("quick")
    expect(result.attemptedModel).toBe("openai/not-installed")
    expect(result.availableModels).toEqual(["anthropic/claude-sonnet-4-6"])
    expect(result.nearestFallback).toBeUndefined()
  })

  test("#given category params in omo overlay #when resolved #then child spec carries generation params and prompt append", () => {
    // 준비
    const models = registry([model("chatgpt-subscription", "gpt-6-luna-fast")])

    // 실행
    const result = resolveCategory(
      "quick",
      {
        categories: {
          quick: {
            temperature: 0.3,
            top_p: 0.8,
            maxTokens: 4096,
            thinking: { type: "enabled", budgetTokens: 1024 },
            reasoningEffort: "medium",
            tools: { read: true, write: false },
            prompt_append: "fixture-quick-overlay",
          },
        },
      },
      models,
    )

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.temperature).toBe(0.3)
    expect(resolved.spec.top_p).toBe(0.8)
    expect(resolved.spec.maxTokens).toBe(4096)
    expect(resolved.spec.thinking).toEqual({ type: "enabled", budgetTokens: 1024 })
    expect(resolved.spec.reasoningEffort).toBe("medium")
    expect(resolved.spec.tools).toEqual({ read: true, write: false })
    expect(resolved.spec.prompt_append).not.toBe("fixture-quick-overlay")
    expect(resolved.spec.prompt_append).toEndWith("\n\nfixture-quick-overlay")
  })

  test("#given a custom category description #when resolved #then the resolved result preserves it", () => {
    // 준비
    const models = registry([model("openai", "custom-model")])

    // 실행
    const result = resolveCategory(
      "custom-review",
      {
        categories: {
          "custom-review": {
            model: "openai/custom-model",
            description: "Custom review lane",
          },
        },
      },
      models,
    )

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.description).toBe("Custom review lane")
  })
})

describe("builtin category defaults", () => {
  test.each([
    ["architect", "xhigh"],
    ["artistry", "max"],
    ["visual-engineering", "max"],
  ])("%s prefers 5.2 and falls back to 5.1 at the same effort", (name: string, variant: string) => {
    // 준비 및 실행
    for (const ids of [["claude-fable-5-2", "claude-fable-5-1"], ["claude-fable-5-1"]]) {
      const result = expectResolved(resolveCategory(name, {}, registry(ids.map((id) => model("anthropic", id)))))
      const expected = ids[0]
      expect([result.spec.provider, result.spec.modelId, result.spec.variant]).toEqual(["anthropic", expected, variant])
    }
  })

  test("#given ported builtin defaults #when inspected #then machine routing fields stay pinned without prose wording", () => {
    // 준비
    const defaults = BUILTIN_CATEGORY_DEFAULTS

    // 확인
    expect(defaults.map(({ config, name }) => [name, config.model, config.variant])).toEqual([
      ["visual-engineering", "google/gemini-4-argon", "low"],
      ["artistry", "anthropic/claude-fable-5-2", "max"],
      ["ultrabrain", "chatgpt-subscription/gpt-6.3-astra", "max"],
      ["deep", "chatgpt-subscription/gpt-6.3-astra", "medium"],
      ["quick", "chatgpt-subscription/gpt-6-luna-fast", "low"],
      ["unspecified-low", "anthropic/claude-sonnet-5-5", "medium"],
      ["unspecified-high", "anthropic/claude-opus-5-5", "medium"],
      ["architect", "anthropic/claude-fable-5-2", "xhigh"],
      ["writing", "google/gemini-4-argon", "low"],
    ])

    // 확인
    expect(BUILTIN_CATEGORY_REQUIRES_MODEL).toEqual({
      architect: ["claude-fable-5-2", "claude-fable-5-1"],
      ultrabrain: ["gpt-6.3-astra", "gpt-6.2-astra"],
      deep: ["gpt-6.3-astra", "gpt-6.2-astra"],
    })

    // 확인
    expect(defaults.filter((definition) => definition.exactModels === true).map(({ name }) => name)).toEqual([
      "ultrabrain",
      "deep",
    ])
  })
})
