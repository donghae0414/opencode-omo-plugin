// senpi senpi-task `category/gpt-5.6-sol-routing.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { resolveCategory } from "../../../../src/memory/worker/category/index"

type FakeModel = {
  readonly provider: string
  readonly id: string
}

const solModel: FakeModel = { provider: "opencode", id: "gpt-5.6-sol" }
const registry = {
  getAvailable: (): readonly FakeModel[] => [solModel],
  find: (provider: string, modelId: string): FakeModel | undefined =>
    provider === solModel.provider && modelId === solModel.id ? solModel : undefined,
}

describe("GPT-5.6 Sol category routing", () => {
  for (const category of ["ultrabrain", "deep"] as const) {
    test(`#given only OpenCode Sol #when ${category} resolves #then the exact-model lane is unavailable`, () => {
      // 준비 및 실행
      const result = resolveCategory(category, {}, registry)

      // 확인
      expect(result.kind).toBe("model_unavailable")
      expect(result.availableCategories).not.toContain(category)
    })
  }

  test("#given only OpenCode Sol #when unspecified-low resolves #then it runs OpenCode GPT-5.6 Sol at medium", () => {
    // 준비 및 실행
    const result = resolveCategory("unspecified-low", {}, registry)

    // 확인
    expect(result.kind).toBe("resolved")
    if (result.kind !== "resolved") throw new Error("Expected resolved")
    expect(result.spec).toMatchObject({ provider: "opencode", modelId: "gpt-5.6-sol", variant: "medium" })
  })

  test("#given only xAI grok-4.7 #when unspecified-low resolves #then it uses the xhigh grok rung", () => {
    // 준비
    const grokModel: FakeModel = { provider: "xai", id: "grok-4.7" }
    const grokRegistry = {
      getAvailable: (): readonly FakeModel[] => [grokModel],
      find: (provider: string, modelId: string): FakeModel | undefined =>
        provider === grokModel.provider && modelId === grokModel.id ? grokModel : undefined,
    }

    // 실행
    const result = resolveCategory("unspecified-low", {}, grokRegistry)

    // 확인
    expect(result.kind).toBe("resolved")
    if (result.kind !== "resolved") throw new Error("Expected unspecified-low to resolve")
    expect(result.spec).toMatchObject({
      provider: "xai",
      modelId: "grok-4.7",
      variant: "xhigh",
    })
  })

  test("#given only an unlisted Vercel gateway's Terra #when unspecified-low resolves #then the gateway is not used", () => {
    // 준비
    const terraModel: FakeModel = { provider: "vercel", id: "openai/gpt-5.6-terra" }
    const terraRegistry = {
      getAvailable: (): readonly FakeModel[] => [terraModel],
      find: (provider: string, modelId: string): FakeModel | undefined =>
        provider === terraModel.provider && modelId === terraModel.id ? terraModel : undefined,
    }

    // 실행
    const result = resolveCategory("unspecified-low", {}, terraRegistry)

    // 확인
    expect(result.kind).toBe("model_unavailable")
  })
})
