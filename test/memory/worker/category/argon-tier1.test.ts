// senpi senpi-task `category/argon-tier1.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
// - senpi 엔진 카탈로그를 여는 사례를 제외한다.
import { describe, expect, test } from "bun:test"


import { DEFAULT_CATEGORIES } from "../../../../src/memory/worker/category/builtins"
import { CATEGORY_FALLBACK_CHAINS } from "../../../../src/memory/worker/category/fallback-chains"
import { resolveCategory } from "../../../../src/memory/worker/category/resolver"
import type { SenpiModelPort, SenpiModelRegistryPort } from "../../../../src/memory/worker/category/types"

// Argon을 제공하는 레지스트리와 제공하지 않는 레지스트리를 검사한다 (#10187).

const ARGON_RUNG = { providers: ["google", "google-vertex", "opencode"], model: "gemini-4-argon", variant: "low" }
type ArgonCategory = "visual-engineering" | "writing"
const ARGON_CATEGORIES: readonly ArgonCategory[] = ["visual-engineering", "writing"]

function model(provider: string, id: string): SenpiModelPort {
  return { provider, id }
}

function registry(models: readonly SenpiModelPort[]): SenpiModelRegistryPort<SenpiModelPort> {
  return {
    getAvailable: () => models,
    find: (provider: string, id: string) => models.find((entry) => entry.provider === provider && entry.id === id),
  }
}

function expectResolved(result: ReturnType<typeof resolveCategory<SenpiModelPort>>) {
  if (result.kind !== "resolved") throw new Error(`expected resolved, got ${result.kind}`)
  return result
}

describe("Argon leads visual-engineering and writing (#10187)", () => {
  test.each<ArgonCategory>([...ARGON_CATEGORIES])(
    "#given the builtin %s chain #then its head is the Argon low rung and the rest is the previous chain",
    (name) => {
      const chain = CATEGORY_FALLBACK_CHAINS[name]
      expect(chain[0]).toEqual(ARGON_RUNG)
      expect(DEFAULT_CATEGORIES[name]).toMatchObject({ model: "google/gemini-4-argon", variant: "low" })
    },
  )

  test.each<ArgonCategory>([...ARGON_CATEGORIES])(
    "#given a registry serving google/gemini-4-argon #when %s resolves #then Argon low is a primary hit",
    (name) => {
      const models = registry([
        model("google", "gemini-4-argon"),
        model("anthropic", "claude-fable-5-1"),
        model("anthropic", "claude-opus-5-5"),
      ])

      const resolved = expectResolved(resolveCategory(name, {}, models))

      expect(resolved.spec.provider).toBe("google")
      expect(resolved.spec.modelId).toBe("gemini-4-argon")
      expect(resolved.spec.variant).toBe("low")
      expect(resolved.modelSelection.matchedFallback).toBe(false)
    },
  )

  test("#given a registry serving only the previous heads #when both resolve #then they land on the previous head rung", () => {
    const models = registry([model("anthropic", "claude-fable-5-1"), model("anthropic", "claude-opus-5-5")])

    const visual = expectResolved(resolveCategory("visual-engineering", {}, models))
    const writing = expectResolved(resolveCategory("writing", {}, models))

    expect([visual.spec.provider, visual.spec.modelId, visual.spec.variant]).toEqual([
      "anthropic",
      "claude-fable-5-1",
      "max",
    ])
    expect([writing.spec.provider, writing.spec.modelId, writing.spec.variant]).toEqual([
      "anthropic",
      "claude-opus-5-5",
      "low",
    ])
  })

})
