// senpi senpi-task `model-exclusion.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
// - 에이전트 선택을 호출하는 사례를 제외한다.
import { describe, expect, test } from "bun:test"

import type { OmoConfig } from "../../../../src/memory/worker/category/types"

import { resolveAvailableCategoryNames, resolveCategory } from "../../../../src/memory/worker/category/index"

type FakeModel = { readonly provider: string; readonly id: string }

function registry(selectors: readonly string[]) {
  const models: readonly FakeModel[] = selectors.map((selector) => {
    const slash = selector.indexOf("/")
    return { provider: selector.slice(0, slash), id: selector.slice(slash + 1) }
  })
  return {
    getAvailable: () => models,
    find: (provider: string, modelId: string) =>
      models.find((model) => model.provider === provider && model.id === modelId),
  }
}

const CLAUDE_AND_KIMI = registry([
  "anthropic/claude-fable-5-1",
  "anthropic/claude-opus-5-5",
  "kimi-for-coding/k3.1-pro",
  "openai/gpt-6.1-sol",
])
const NO_FABLE: OmoConfig = { exclude_models: ["claude-fable-*"] }

function resolvedChain(result: ReturnType<typeof resolveCategory>): readonly string[] {
  if (result.kind !== "resolved") throw new Error(`expected a resolved category, got ${result.kind}`)
  return [
    `${result.spec.provider}/${result.spec.modelId}`,
    ...(result.spec.fallback_models ?? []).map((model) => model.display),
  ]
}

describe("exclude_models in the spawn resolvers", () => {
  test("#given artistry's Fable head rung excluded #when the category resolves #then the next rung leads and Fable never runs", () => {
    // 실행
    const result = resolveCategory("artistry", NO_FABLE, CLAUDE_AND_KIMI)

    // 확인
    expect(resolvedChain(result)).toEqual(["anthropic/claude-opus-5-5", "kimi-for-coding/k3.1-pro"])
  })

  test("#given a user pin that is itself excluded #when the category resolves #then the pin is treated like a model with no login", () => {
    // 준비
    const pinOnly: OmoConfig = {
      exclude_models: ["openai/gpt-6.1-sol"],
      categories: { artistry: { model: "openai/gpt-6.1-sol" } },
    }
    const pinWithFallback: OmoConfig = {
      exclude_models: ["openai/gpt-6.1-sol"],
      categories: { artistry: { model: "openai/gpt-6.1-sol", fallback_models: ["anthropic/claude-opus-5-5"] } },
    }

    // 실행
    const alone = resolveCategory("artistry", pinOnly, CLAUDE_AND_KIMI)
    const walked = resolvedChain(resolveCategory("artistry", pinWithFallback, CLAUDE_AND_KIMI))

    // 확인
    expect(alone.kind).toBe("model_unavailable")
    expect(walked).toEqual(["anthropic/claude-opus-5-5", "kimi-for-coding/k3.1-pro"])
  })

  test("#given a category whose every rung is excluded #when listing available categories #then it is gone", () => {
    // 준비
    const fableOnly = registry(["anthropic/claude-fable-5-1", "anthropic/claude-fable-5"])

    // 실행
    const names = resolveAvailableCategoryNames(NO_FABLE, fableOnly)

    // 확인
    expect(names).not.toContain("artistry")
    expect(resolveAvailableCategoryNames({}, fableOnly)).toContain("artistry")
  })

})
