// senpi omo-senpi `components/memory/worker/resolve-model.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 플러그인 모델 설정 타입으로 경고 기본값을 지정한다.
// allow: SIZE_OK — 업스트림 테스트의 공유 픽스처와 시나리오를 함께 유지한다.
import { describe, expect, test } from "bun:test"

import type { OmoConfig, SenpiModelPort } from "../../../src/memory/worker/category/types"

import { resolveReflectionModel, shouldWarnCategoryUnavailable } from "../../../src/memory/worker/resolve-model"

const model: SenpiModelPort = { provider: "omo-mock", id: "mock-1" }
const registry = {
  getAvailable: () => [model],
  find: (provider: string, modelId: string) =>
    provider === model.provider && modelId === model.id ? model : undefined,
}

describe("resolveReflectionModel", () => {
  test("#given quick category model and reasoning #when resolved #then it returns the Senpi model selector and thinking level", () => {
    const config: OmoConfig = {
      categories: { quick: { model: "omo-mock/mock-1", reasoning: "high" } },
    }

    const result = resolveReflectionModel("quick", config, registry)

    expect(result).toEqual({
      kind: "resolved",
      category: "quick",
      model: "omo-mock/mock-1",
      thinking: "high",
      fallbacks: [],
    })
  })

  test("#given an empty model registry #when quick cannot resolve #then it fails closed as category_unavailable", () => {
    const config: OmoConfig = { categories: {} }

    const result = resolveReflectionModel("quick", config, {
      getAvailable: () => [],
      find: () => undefined,
    })

    expect(result.kind).toBe("category_unavailable")
    if (result.kind === "category_unavailable") {
      expect(result.category).toBe("quick")
      expect(result.attemptedChain?.length).toBeGreaterThan(0)
    }
  })

  test("#given a pinned user model with a stale availability snapshot #when resolved #then find() wins over the gate", () => {
    // 목록 스냅샷은 비어 있지만 직접 조회로 고정 모델을 찾는다.
    const staleRegistry = {
      getAvailable: () => [],
      find: (provider: string, modelId: string) =>
        provider === model.provider && modelId === model.id ? model : undefined,
    }
    const config: OmoConfig = {
      categories: { quick: { model: "omo-mock/mock-1" } },
    }

    const result = resolveReflectionModel("quick", config, staleRegistry)

    // 고정 모델에 추론 설정이 없으면 quick의 기본값인 low를 쓴다.
    expect(result).toEqual({
      kind: "resolved",
      category: "quick",
      model: "omo-mock/mock-1",
      thinking: "low",
      fallbacks: [],
    })
  })

  test("#given a pinned model that find() cannot locate #when resolved #then it still fails closed", () => {
    const staleRegistry = {
      getAvailable: () => [],
      find: () => undefined,
    }
    const config: OmoConfig = {
      categories: { quick: { model: "omo-mock/ghost" } },
    }

    const result = resolveReflectionModel("quick", config, staleRegistry)

    expect(result.kind).toBe("category_unavailable")
  })

  test("#given canonical models and a stale availability snapshot #when find locates the chain #then reflection preserves every fallback", () => {
    const primary: SenpiModelPort = { provider: "extension-only", id: "primary" }
    const fallback: SenpiModelPort = { provider: "omo-mock", id: "mock-1" }
    const staleRegistry = {
      getAvailable: () => [],
      find: (provider: string, modelId: string) =>
        [primary, fallback].find((candidate) => candidate.provider === provider && candidate.id === modelId),
    }
    const config: OmoConfig = {
      categories: {
        quick: {
          models: [
            { model: "extension-only/primary", reasoning: "off" },
            { model: "omo-mock/mock-1", reasoning: "minimal" },
          ],
        },
      },
    }

    const result = resolveReflectionModel("quick", config, staleRegistry)

    expect(result).toEqual({
      kind: "resolved",
      category: "quick",
      model: "extension-only/primary",
      thinking: "off",
      fallbacks: [{ model: "omo-mock/mock-1", thinking: "minimal" }],
    })
  })

  test("#given the LAST canonical rung is selected #when earlier rungs are still findable #then they remain reflection fallbacks", () => {
    // 목록에는 마지막 후보만 있다. 직접 조회로 앞의 후보도 찾는다.
    const earlier: SenpiModelPort = { provider: "extension-only", id: "primary" }
    const selected: SenpiModelPort = { provider: "omo-mock", id: "mock-1" }
    const snapshotRegistry = {
      getAvailable: () => [selected],
      find: (provider: string, modelId: string) =>
        [earlier, selected].find((candidate) => candidate.provider === provider && candidate.id === modelId),
    }
    const config: OmoConfig = {
      categories: {
        quick: {
          models: [
            { model: "extension-only/primary", reasoning: "off" },
            { model: "omo-mock/mock-1", reasoning: "minimal" },
          ],
        },
      },
    }

    const result = resolveReflectionModel("quick", config, snapshotRegistry)

    expect(result).toEqual({
      kind: "resolved",
      category: "quick",
      model: "omo-mock/mock-1",
      thinking: "minimal",
      fallbacks: [{ model: "extension-only/primary", thinking: "off" }],
    })
  })

  test("#given legacy fallback_models and a stale availability snapshot #when find locates the chain #then reflection preserves every fallback", () => {
    const primary: SenpiModelPort = { provider: "extension-only", id: "primary" }
    const fallback: SenpiModelPort = { provider: "omo-mock", id: "mock-1" }
    const staleRegistry = {
      getAvailable: () => [],
      find: (provider: string, modelId: string) =>
        [primary, fallback].find((candidate) => candidate.provider === provider && candidate.id === modelId),
    }
    const config: OmoConfig = {
      categories: {
        quick: {
          model: "extension-only/primary",
          reasoning: "off",
          fallback_models: [{ model: "omo-mock/mock-1", reasoning: "minimal" }],
        },
      },
    }

    const result = resolveReflectionModel("quick", config, staleRegistry)

    expect(result).toEqual({
      kind: "resolved",
      category: "quick",
      model: "extension-only/primary",
      thinking: "off",
      fallbacks: [{ model: "omo-mock/mock-1", thinking: "minimal" }],
    })
  })

  describe("#given no category rung covers the connected providers", () => {
    // quick 후보에 없는 제공자도 레지스트리에서 찾는다(제보 1537678248337739826).
    const flash = {
      provider: "google",
      id: "gemini-3.6-flash",
      cost: { input: 0.3, output: 2.5, cacheRead: 0.03 },
      contextWindow: 1_000_000,
    }
    const pro = {
      provider: "google",
      id: "gemini-3.1-pro",
      cost: { input: 2, output: 12, cacheRead: 0.2 },
      contextWindow: 1_000_000,
    }
    const embedding = {
      provider: "google",
      id: "text-embedding-005",
      cost: { input: 0.01, output: 0, cacheRead: 0 },
      contextWindow: 8192,
    }
    const liveRegistry = {
      getAvailable: () => [pro, embedding, flash],
      find: (provider: string, modelId: string) =>
        [pro, embedding, flash].find((candidate) => candidate.provider === provider && candidate.id === modelId),
    }

    test("#when the live registry exposes priced chat models #then the cheapest one resolves as registry fallback", () => {
      const result = resolveReflectionModel("quick", { categories: {} }, liveRegistry)

      expect(result.kind).toBe("resolved")
      if (result.kind === "resolved") {
        expect(result.model).toBe("google/gemini-3.6-flash")
        expect(result.source).toBe("registry_fallback")
        expect(result.fallbacks).toEqual([{ model: "google/gemini-3.1-pro" }])
      }
    })

    test("#when a pricier session model is also present #then the registry candidate still wins the ladder", () => {
      // 세션의 pro 모델보다 레지스트리의 flash 모델이 저렴하다.
      const result = resolveReflectionModel("quick", { categories: {} }, liveRegistry, {
        sessionModel: { provider: "google", id: "gemini-3.1-pro" },
      })

      expect(result.kind).toBe("resolved")
      if (result.kind === "resolved") {
        expect(result.model).toBe("google/gemini-3.6-flash")
        expect(result.source).toBe("registry_fallback")
      }
    })

    test("#when the session model is cheaper than every registry candidate #then the cost chooser inherits it", () => {
      // 레지스트리 후보보다 세션 모델이 저렴하다.
      const pricey = {
        provider: "google",
        id: "gemini-3.1-pro",
        cost: { input: 2, output: 12, cacheRead: 0.2 },
        contextWindow: 1_000_000,
      }
      const cheapSession = {
        provider: "google",
        id: "gemini-3.6-flash",
        cost: { input: 0.3, output: 2.5, cacheRead: 0.03 },
        contextWindow: 1_000_000,
      }
      const pricedRegistry = {
        getAvailable: () => [pricey],
        find: (provider: string, modelId: string) =>
          [pricey, cheapSession].find((entry) => entry.provider === provider && entry.id === modelId),
      }

      const result = resolveReflectionModel("quick", { categories: {} }, pricedRegistry, {
        sessionModel: { provider: "google", id: "gemini-3.6-flash" },
      })

      expect(result.kind).toBe("resolved")
      if (result.kind === "resolved") {
        expect(result.model).toBe("google/gemini-3.6-flash")
        expect(result.source).toBe("session_inherit")
      }
    })

    test("#when the registry scan finds nothing but a session model exists #then reflection inherits the session model", () => {
      const emptyRegistry = { getAvailable: () => [], find: () => undefined }

      const result = resolveReflectionModel("quick", { categories: {} }, emptyRegistry, {
        sessionModel: { provider: "anthropic", id: "claude-opus-5-5", thinking: "low" },
      })

      expect(result).toEqual({
        kind: "resolved",
        category: "quick",
        model: "anthropic/claude-opus-5-5",
        thinking: "low",
        source: "session_inherit",
        fallbacks: [],
      })
    })

    test("#when even the registry object is missing #then the session model still resolves", () => {
      const result = resolveReflectionModel("quick", { categories: {} }, undefined, {
        sessionModel: { provider: "anthropic", id: "claude-opus-5-5" },
      })

      expect(result.kind).toBe("resolved")
      if (result.kind === "resolved") {
        expect(result.model).toBe("anthropic/claude-opus-5-5")
        expect(result.source).toBe("session_inherit")
      }
    })

    test("#when an explicitly pinned model is unresolvable but other models exist #then the fallback keeps reflection alive", () => {
      // 고정 모델 검색 실패는 disable:true와 다르다. 레지스트리 대체 모델을 선택하고 그 출처를 표시한다.
      const result = resolveReflectionModel(
        "quick",
        { categories: { quick: { model: "google/ghost-model" } } },
        liveRegistry,
      )

      expect(result.kind).toBe("resolved")
      if (result.kind === "resolved") {
        expect(result.model).toBe("google/gemini-3.6-flash")
        expect(result.source).toBe("registry_fallback")
      }
    })

    test("#when neither registry nor session model can help #then it still fails closed", () => {
      const result = resolveReflectionModel(
        "quick",
        { categories: {} },
        { getAvailable: () => [], find: () => undefined },
      )

      expect(result.kind).toBe("category_unavailable")
    })
  })

  test("#given the task warning suppression convention #when evaluated #then global opt-out and per-category opt-in retain their precedence", () => {
    const globallySuppressed: OmoConfig = {
      task: { warnings: { unavailable_categories: false } },
    }
    const categoryOptIn: OmoConfig = {
      task: { warnings: { unavailable_categories: false } },
      categories: { quick: { warn_unavailable: true } },
    }

    expect(shouldWarnCategoryUnavailable(globallySuppressed, "quick")).toBe(false)
    expect(shouldWarnCategoryUnavailable(categoryOptIn, "quick")).toBe(true)
    expect(shouldWarnCategoryUnavailable({ categories: { quick: { model: "missing/model" } } }, "quick")).toBe(false)
  })

  describe("#given a category pinned to a model outside its builtin chain", () => {
    // 고정 모델을 실행할 수 없을 때 연결된 내장 후보를 시도할 수 있어야 한다.
    const pinned: SenpiModelPort = { provider: "devin", id: "swe-2-low" }
    const deepseek: SenpiModelPort = { provider: "deepseek", id: "deepseek-flash" }
    const haiku: SenpiModelPort = { provider: "anthropic", id: "claude-haiku-5-5" }
    const userRung: SenpiModelPort = { provider: "omo-mock", id: "mock-1" }
    const connected = [pinned, deepseek, haiku, userRung]
    const liveRegistry = {
      getAvailable: () => connected,
      find: (provider: string, modelId: string) =>
        connected.find((candidate) => candidate.provider === provider && candidate.id === modelId),
    }

    test("#when resolved #then the builtin chain's connected rungs follow the pin as fallbacks", () => {
      const result = resolveReflectionModel(
        "quick",
        { categories: { quick: { model: "devin/swe-2-low" } } },
        liveRegistry,
      )

      expect(result.kind).toBe("resolved")
      if (result.kind === "resolved") {
        expect(result.model).toBe("devin/swe-2-low")
        expect(result.fallbacks).toEqual([
          { model: "anthropic/claude-haiku-5-5", thinking: "medium" },
          { model: "deepseek/deepseek-flash", thinking: "off" },
        ])
      }
    })

    test("#when the user also configured a chain #then the user rungs keep priority over the builtin ones", () => {
      const config: OmoConfig = {
        categories: { quick: { models: ["devin/swe-2-low", "omo-mock/mock-1"] } },
      }

      const result = resolveReflectionModel("quick", config, liveRegistry)

      expect(result.kind === "resolved" ? result.fallbacks.map((fallback) => fallback.model) : []).toEqual([
        "omo-mock/mock-1",
        "anthropic/claude-haiku-5-5",
        "deepseek/deepseek-flash",
      ])
    })
  })

  test("#given a pinned user model whose model id contains a slash #when the availability snapshot is stale #then the whole model id is looked up rather than its first segment", () => {
    // 모델 ID 안의 슬래시를 보존한다. 최초 조회 때 목록 스냅샷은 비어 있다.
    const slashed: SenpiModelPort = { provider: "apitopia", id: "z-ai/glm-5.2-ultrafast-unlocked" }
    const lookups: { readonly provider: string; readonly modelId: string }[] = []
    const staleRegistry = {
      getAvailable: () => [],
      find: (provider: string, modelId: string) => {
        lookups.push({ provider, modelId })
        return provider === slashed.provider && modelId === slashed.id ? slashed : undefined
      },
    }
    const config: OmoConfig = {
      categories: { quick: { model: "apitopia/z-ai/glm-5.2-ultrafast-unlocked" } },
    }

    const result = resolveReflectionModel("quick", config, staleRegistry)

    // 직접 조회에도 잘리지 않은 전체 모델 ID를 넘긴다.
    expect(result).toEqual({
      kind: "resolved",
      category: "quick",
      model: "apitopia/z-ai/glm-5.2-ultrafast-unlocked",
      thinking: "low",
      fallbacks: [],
    })
    expect(lookups).not.toContainEqual({ provider: "apitopia", modelId: "z-ai" })
  })
})
