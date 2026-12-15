// senpi senpi-task `category/anthropic-lane.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
// - 에이전트 선택을 호출하는 사례를 제외한다.
import { describe, expect, test } from "bun:test"

import { resolveCategory } from "../../../../src/memory/worker/category/index"

// 구독 공급자가 종량제 공급자보다 먼저 선택되는지 검사한다 (#8051).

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

function expectResolvedCategory(
  result: ReturnType<typeof resolveCategory<FakeModel>>,
): Extract<typeof result, { readonly kind: "resolved" }> {
  if (result.kind !== "resolved") throw new Error(`Expected resolved category, got ${result.kind}`)
  return result
}

const CLAUDE_IDS = ["claude-fable-5-1", "claude-opus-5-5", "claude-sonnet-4-6"] as const

// 레지스트리에 종량제 공급자를 먼저 넣어도 구독 공급자를 선택해야 한다.
function subscriptionAndMeteredRegistry(): FakeRegistry {
  return registry(CLAUDE_IDS.flatMap((id) => [model("opencode", id), model("anthropic-subscription", id)]))
}

describe("builtin Claude rungs under the senpi harness", () => {
  test("#given anthropic-subscription and opencode both serve Fable 5.1 #when architect resolves #then the subscription lane wins", () => {
    // 실행
    const resolved = expectResolvedCategory(resolveCategory("architect", {}, subscriptionAndMeteredRegistry()))

    // 확인
    expect(resolved.spec.provider).toBe("anthropic-subscription")
    expect(resolved.spec.modelId).toBe("claude-fable-5-1")
    expect(resolved.spec.variant).toBe("xhigh")
    expect(resolved.modelSelection.fallbackEntry?.providers[0]).toBe("anthropic-subscription")
  })

  test("#given anthropic-subscription and opencode both serve Opus 5 #when unspecified-high resolves #then the subscription lane wins", () => {
    // 실행
    const resolved = expectResolvedCategory(resolveCategory("unspecified-high", {}, subscriptionAndMeteredRegistry()))

    // 확인
    expect(resolved.spec.provider).toBe("anthropic-subscription")
    expect(resolved.spec.modelId).toBe("claude-opus-5-5")
    expect(resolved.spec.variant).toBe("medium")
  })

})
