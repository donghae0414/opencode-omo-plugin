// senpi senpi-task `category/resolve-category-boundary.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { resolveCategory } from "../../../../src/memory/worker/category/index"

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

function throwingProviderAccessorModel(message: string): object {
  return Object.defineProperties(
    {},
    {
      provider: {
        enumerable: true,
        get() {
          throw new Error(message)
        },
      },
      id: {
        enumerable: true,
        value: "gpt-6-luna-fast",
      },
    },
  )
}

function expectResolved(
  result: ReturnType<typeof resolveCategory<FakeModel>>,
): Extract<typeof result, { readonly kind: "resolved" }> {
  if (result.kind !== "resolved") {
    throw new Error(`Expected resolved category, got ${result.kind}`)
  }
  return result
}

describe("resolveCategory boundary parsing", () => {
  test("#given a registry model with legal headers #when resolved #then the header-bearing model is accepted", () => {
    // 준비
    const headerModel = {
      provider: "chatgpt-subscription",
      id: "gpt-6-luna-fast",
      headers: { "User-Agent": "test" },
    }

    // 실행
    const result = resolveCategory("quick", {}, registry([headerModel]))

    // 확인
    const resolved = expectResolved(result)
    expect(resolved.spec.provider).toBe("chatgpt-subscription")
    expect(resolved.spec.modelId).toBe("gpt-6-luna-fast")
    expect(resolved.spec.model).toBe(headerModel)
  })

  test("#given a malformed registry entry #when resolved #then category resolution returns sanitized model_unavailable instead of throwing", () => {
    // 준비
    const malformedRegistry = {
      getAvailable: () => [null],
      find: () => undefined,
    }

    // 실행
    const result = resolveCategory("quick", {}, malformedRegistry)

    // 확인
    expect(result.kind).toBe("model_unavailable")
    if (result.kind !== "model_unavailable") throw new Error("Expected unavailable result")
    expect(result.category).toBe("quick")
    expect(result.attemptedModel).toBe("chatgpt-subscription/gpt-6-luna-fast")
    expect(result.availableModels).toEqual([])
  })

  test("#given getAvailable returns a throwing-accessor model #when resolved #then category resolution returns sanitized model_unavailable", () => {
    // 준비
    const throwingModel = throwingProviderAccessorModel("hidden available accessor marker")
    const resolver = () =>
      resolveCategory(
        "quick",
        {},
        {
          getAvailable: () => [throwingModel],
          find: () => undefined,
        },
      )

    // 실행
    expect(resolver).not.toThrow()
    const result = resolver()

    // 확인
    expect(result.kind).toBe("model_unavailable")
    if (result.kind !== "model_unavailable") throw new Error(`Expected unavailable result, got ${result.kind}`)
    expect(result.attemptedModel).toBe("chatgpt-subscription/gpt-6-luna-fast")
    expect(result.availableModels).toEqual([])
    expect(JSON.stringify(result)).not.toContain("hidden available accessor marker")
  })

  test("#given malformed truthy find results #when resolved #then category resolution returns sanitized model_unavailable", () => {
    // 준비
    const malformedFindResults = [
      {},
      { provider: { secret: "hidden" }, id: ["gpt-6-luna-fast"] },
      { provider: "chatgpt-subscription", id: "gpt-6-luna-fast", password: "hidden" },
      { provider: "chatgpt-subscription", id: "gpt-6-luna-fast", accessToken: "hidden" },
      { provider: "chatgpt-subscription", id: "gpt-6-luna-fast", privateToken: "hidden" },
    ]
    const availableModel = model("chatgpt-subscription", "gpt-6-luna-fast")

    // 실행
    const results = malformedFindResults.map((findResult) =>
      resolveCategory(
        "quick",
        {},
        {
          getAvailable: () => [availableModel],
          find: () => findResult,
        },
      ),
    )

    // 확인
    for (const result of results) {
      expect(result.kind).toBe("model_unavailable")
      if (result.kind !== "model_unavailable") throw new Error(`Expected unavailable result, got ${result.kind}`)
      expect(result.attemptedModel).toBe("chatgpt-subscription/gpt-6-luna-fast")
      expect(result.availableModels).toEqual(["chatgpt-subscription/gpt-6-luna-fast"])
      expect(JSON.stringify(result)).not.toContain("hidden")
    }
  })

  test("#given find returns a throwing-accessor model #when resolved #then category resolution returns sanitized model_unavailable", () => {
    // 준비
    const availableModel = model("chatgpt-subscription", "gpt-6-luna-fast")
    const throwingModel = throwingProviderAccessorModel("hidden find accessor marker")
    const resolver = () =>
      resolveCategory(
        "quick",
        {},
        {
          getAvailable: () => [availableModel],
          find: () => throwingModel,
        },
      )

    // 실행
    expect(resolver).not.toThrow()
    const result = resolver()

    // 확인
    expect(result.kind).toBe("model_unavailable")
    if (result.kind !== "model_unavailable") throw new Error(`Expected unavailable result, got ${result.kind}`)
    expect(result.attemptedModel).toBe("chatgpt-subscription/gpt-6-luna-fast")
    expect(result.availableModels).toEqual(["chatgpt-subscription/gpt-6-luna-fast"])
    expect(JSON.stringify(result)).not.toContain("hidden find accessor marker")
  })

  test("#given find returns an empty or mismatched identity #when resolved #then category resolution rejects the registry result", () => {
    // 준비
    const availableModel = model("chatgpt-subscription", "gpt-6-luna-fast")
    const malformedFindResults = [
      { provider: "", id: "" },
      { provider: "evil", id: "other" },
      { provider: "chatgpt-subscription", id: "" },
    ] satisfies readonly FakeModel[]

    // 실행
    const results = malformedFindResults.map((findResult) =>
      resolveCategory(
        "quick",
        {},
        {
          getAvailable: () => [availableModel],
          find: () => findResult,
        },
      ),
    )

    // 확인
    for (const result of results) {
      if (result.kind === "resolved") {
        expect(result.modelSelection.selectedModel).toBe("chatgpt-subscription/gpt-6-luna-fast")
        expect(result.spec.provider).not.toBe("evil")
        expect(result.spec.modelId).not.toBe("")
        throw new Error(`Expected unavailable result, got resolved ${result.spec.provider}/${result.spec.modelId}`)
      }
      expect(result.kind).toBe("model_unavailable")
      if (result.kind !== "model_unavailable") throw new Error(`Expected unavailable result, got ${result.kind}`)
      expect(result.attemptedModel).toBe("chatgpt-subscription/gpt-6-luna-fast")
      expect(result.availableModels).toEqual(["chatgpt-subscription/gpt-6-luna-fast"])
      expect(JSON.stringify(result)).not.toContain("evil")
      expect(JSON.stringify(result)).not.toContain("other")
    }
  })

  test("#given inherited model identity fields #when resolved #then category resolution rejects them without leaking prototype data", () => {
    // 준비
    const availableModel = model("chatgpt-subscription", "gpt-6-luna-fast")
    const inheritedIdentityModel: object = Object.create({
      provider: "chatgpt-subscription",
      id: "gpt-6-luna-fast",
      privateToken: "hidden",
    })

    // 실행
    const result = resolveCategory(
      "quick",
      {},
      {
        getAvailable: () => [availableModel],
        find: () => inheritedIdentityModel,
      },
    )

    // 확인
    expect(result.kind).toBe("model_unavailable")
    if (result.kind !== "model_unavailable") throw new Error(`Expected unavailable result, got ${result.kind}`)
    expect(result.attemptedModel).toBe("chatgpt-subscription/gpt-6-luna-fast")
    expect(result.availableModels).toEqual(["chatgpt-subscription/gpt-6-luna-fast"])
    expect(JSON.stringify(result)).not.toContain("hidden")
  })

  test("#given non-array registry availability #when resolved #then category resolution returns sanitized model_unavailable instead of throwing", () => {
    // 준비
    const malformedAvailableResults = [
      null,
      { 0: model("chatgpt-subscription", "gpt-6-luna-fast"), length: 1 },
      "chatgpt-subscription/gpt-6-luna-fast",
    ]

    // 실행
    const results = malformedAvailableResults.map((availableResult) =>
      resolveCategory(
        "quick",
        {},
        {
          getAvailable: () => availableResult,
          find: () => model("chatgpt-subscription", "gpt-6-luna-fast"),
        },
      ),
    )

    // 확인
    for (const result of results) {
      expect(result.kind).toBe("model_unavailable")
      if (result.kind !== "model_unavailable") throw new Error(`Expected unavailable result, got ${result.kind}`)
      expect(result.attemptedModel).toBe("chatgpt-subscription/gpt-6-luna-fast")
      expect(result.availableModels).toEqual([])
    }
  })

  test("#given prototype-shaped category names #when resolved #then they return not_found instead of inherited object values", () => {
    // 준비
    const models = registry([model("chatgpt-subscription", "gpt-6-luna-fast")])

    // 실행
    const results = ["__proto__", "toString", "hasOwnProperty"].map((category) => resolveCategory(category, {}, models))

    // 확인
    expect(results.map((result) => result.kind)).toEqual(["not_found", "not_found", "not_found"])
    for (const result of results) {
      if (result.kind !== "not_found") throw new Error(`Expected not_found result, got ${result.kind}`)
      expect(result.availableCategories).toContain("quick")
    }
  })
})
