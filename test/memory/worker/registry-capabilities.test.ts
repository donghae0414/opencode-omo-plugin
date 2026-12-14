// senpi omo-senpi `components/memory/worker/registry-capabilities.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 레지스트리 컨텍스트 한도만 검사한다. 플러그인은 출력 한도, thinking 단계, 번들 스냅샷을 반환하지 않는다.
import { describe, expect, test } from "bun:test"

import { registryModelCapabilities } from "../../../src/memory/worker/registry-capabilities"

describe("registryModelCapabilities (#16248)", () => {
  test("#given a registry model the snapshot does not know #when resolved #then the context window comes from the registry", () => {
    const capabilities = registryModelCapabilities("acme", "nova-9", {
      provider: "acme",
      id: "nova-9",
      contextWindow: 400_000,
      maxTokens: 64_000,
      reasoning: true,
      thinkingLevelMap: { minimal: null, xhigh: "xhigh" },
    })

    expect(capabilities.contextWindow).toBe(400_000)
  })

  test("#given a registry window that disagrees with the bundled snapshot #when resolved #then the registry wins", () => {
    const capabilities = registryModelCapabilities("kimi", "kimi-k3.1-pro", { contextWindow: 256_000 })

    expect(capabilities.contextWindow).toBe(256_000)
  })
})
