// senpi senpi-task `category/family-rungs.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { resolveCategory } from "../../../../src/memory/worker/category/index"


type FakeModel = { readonly provider: string; readonly id: string }

function registry(ids: readonly string[]) {
  const models: FakeModel[] = ids.map((id) => {
    const slash = id.indexOf("/")
    return { provider: id.slice(0, slash), id: id.slice(slash + 1) }
  })
  return {
    getAvailable: () => models,
    find: (provider: string, modelId: string) =>
      models.find((candidate) => candidate.provider === provider && candidate.id === modelId),
  }
}

function resolvedModel(result: ReturnType<typeof resolveCategory<FakeModel>>): string {
  if (result.kind !== "resolved") throw new Error(`expected resolved, got ${result.kind}`)
  return `${result.spec.provider}/${result.spec.modelId}`
}

describe("builtin categories follow the newest family member (#16240)", () => {
  test("#given the shipped Opus and a newer GA Opus #when unspecified-high resolves #then the newer Opus wins", () => {
    const result = resolveCategory(
      "unspecified-high",
      {},
      registry(["anthropic/claude-opus-5-5", "anthropic/claude-opus-5-6"]),
    )

    expect(resolvedModel(result)).toBe("anthropic/claude-opus-5-6")
  })

  test("#given only a newer GA Opus #when unspecified-high resolves #then it resolves to that Opus", () => {
    const result = resolveCategory("unspecified-high", {}, registry(["anthropic/claude-opus-5-6"]))

    expect(resolvedModel(result)).toBe("anthropic/claude-opus-5-6")
  })

  test("#given only a newer GA Astra #when the gated ultrabrain resolves #then the gate opens on it", () => {
    const result = resolveCategory("ultrabrain", {}, registry(["chatgpt-subscription/gpt-6.3-astra"]))

    expect(resolvedModel(result)).toBe("chatgpt-subscription/gpt-6.3-astra")
  })

  test("#given only a newer Astra Fast #when the exact deep lane resolves #then the Fast tier never serves it", () => {
    const result = resolveCategory("deep", {}, registry(["chatgpt-subscription/gpt-6.3-astra-fast"]))

    expect(result.kind).toBe("model_unavailable")
  })

  test("#given a user category model naming the shipped Opus #when a newer Opus is listed #then the user's model stays", () => {
    const result = resolveCategory(
      "unspecified-high",
      { categories: { "unspecified-high": { model: "anthropic/claude-opus-5-5" } } },
      registry(["anthropic/claude-opus-5-5", "anthropic/claude-opus-5-6"]),
    )

    expect(resolvedModel(result)).toBe("anthropic/claude-opus-5-5")
  })
})
