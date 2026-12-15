// senpi senpi-task `category/anthropic-categories.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
import { describe, expect, it } from "bun:test"

import { ANTHROPIC_CATEGORIES } from "../../../../src/memory/worker/category/anthropic-categories"

const architect = ANTHROPIC_CATEGORIES.find((category) => category.name === "architect")

describe("anthropic builtin categories", () => {
  describe("#given the architect category", () => {
    describe("#when the resolver routes it", () => {
      it("#then it prefers Fable 5.2 at xhigh and accepts either generation", () => {
        expect(architect?.config.model).toBe("anthropic/claude-fable-5-2")
        expect(architect?.config.variant).toBe("xhigh")
        expect(architect?.requiresModel).toEqual(["claude-fable-5-2", "claude-fable-5-1"])
      })
    })
  })
})
