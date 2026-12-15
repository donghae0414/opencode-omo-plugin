// senpi omo-senpi `components/memory/worker/runner-fork-route.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { chooseMemoryLaunchRoute, MEMORY_WORKLOAD_PROFILES } from "../../../src/memory/worker/fork-cost"
import { memoryLaunchRouteInput, reflectionPayloadTokens } from "../../../src/memory/worker/runner-launch-route"

const KIMI = { input: 0.6, cacheRead: 0.15, output: 2.5 }
const LUNA = { input: 0.25, cacheRead: 0.025, output: 2.0 }
const OPUS = { input: 5.0, cacheRead: 0.5, output: 25.0 }
const PARENT_P50 = 156_872

describe("reflection launch route", () => {
  describe("#given a short job on a cheap-cache session model", () => {
    test("#when routed #then fork wins and carries the session model", () => {
      // 실행
      const route = chooseMemoryLaunchRoute({
        surface: "reflection",
        quick: { model: "kimi/kimi-for-coding-highspeed", cost: KIMI },
        session: { model: "openai/gpt-5.6-luna-fast", cost: LUNA },
        parentContextTokens: PARENT_P50,
        turns: MEMORY_WORKLOAD_PROFILES.reflection.turns,
        cacheHit: true,
      })

      // 검사
      expect(route.route).toBe("fork")
      expect(route.model).toBe("openai/gpt-5.6-luna-fast")
    })
  })

  describe("#given a long job on an expensive session model", () => {
    test("#when routed #then quick wins", () => {
      // 실행
      const route = chooseMemoryLaunchRoute({
        surface: "reflection",
        quick: { model: "kimi/kimi-for-coding-highspeed", cost: KIMI },
        session: { model: "anthropic/claude-opus-5-5", cost: OPUS },
        parentContextTokens: PARENT_P50,
        turns: MEMORY_WORKLOAD_PROFILES.reflection.turns,
        cacheHit: true,
      })

      // 검사
      expect(route.route).toBe("quick")
      expect(route.model).toBe("kimi/kimi-for-coding-highspeed")
    })
  })

  describe("#given a parent session near its compaction threshold", () => {
    // `--fork`는 부모 컨텍스트 전체를 자식에 넣는다. 272k 창을 가진 모델에서 on_compaction reflection의 첫 턴이 넘치는 회귀를 막는다.
    test("#when the runner assembles route inputs #then the near-full parent routes quick with window_unfit", () => {
      // 준비
      const registry = {
        getAvailable: () => [],
        find: (provider: string, id: string) =>
          provider === "openai" && id === "gpt-5.6-luna-fast"
            ? { provider, id, cost: LUNA, contextWindow: 272_000 }
            : provider === "kimi" && id === "kimi-for-coding-highspeed"
              ? { provider, id, cost: KIMI, contextWindow: 256_000 }
              : undefined,
      }

      // 실행
      const input = memoryLaunchRouteInput({
        surface: "reflection",
        quickModel: "kimi/kimi-for-coding-highspeed",
        registry,
        sessionModel: { provider: "openai", id: "gpt-5.6-luna-fast" },
        // 272k 창에 190k 부모(0.70 압축 기준), 128 KiB payload(약 32k 토큰), 추가 프롬프트, 21턴을 더하면 0.8 비율을 넘는다. fork를 선택하면 안 된다.
        parentContextTokens: 190_000,
        payloadTokens: 32_768,
        cacheHit: true,
      })
      const route = chooseMemoryLaunchRoute(input)

      // 검사
      expect(input.session?.contextWindow).toBe(272_000)
      expect(input.quick?.contextWindow).toBe(256_000)
      expect(route.route).toBe("quick")
      expect(route.reason).toBe("window_unfit")
      expect(route.model).toBe("kimi/kimi-for-coding-highspeed")
    })
  })
})

describe("reflectionPayloadTokens", () => {
  test("#given captured snapshots #when sized #then it is the serialized entry bytes over four", () => {
    // 준비
    const entries = [{ kind: "user", messageId: "user-1", text: "x".repeat(400) }]
    const bytes = Buffer.byteLength(JSON.stringify(entries), "utf8")

    // 실행 및 검사
    expect(reflectionPayloadTokens([{ conversationId: "conversation-a", snapshot: { entries } }])).toBe(
      Math.ceil(bytes / 4),
    )
    expect(reflectionPayloadTokens([])).toBe(0)
  })
})
