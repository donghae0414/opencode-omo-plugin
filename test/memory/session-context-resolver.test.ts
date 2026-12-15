// senpi omo-senpi `components/memory/session-context-resolver.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 원본 session-context-resolver.ts의 senpi 이벤트 컨텍스트 대신 opencode 세션 메시지로 같은 동작을 검사한다. upstream session-model-resolver.test.ts의 모델 검사도 이 API에 맞췄다.
import { describe, expect, test } from "bun:test"
import { resolveMemorySessionModel, resolveParentCacheReusable, resolveParentContextTokens } from "../../src/memory/session-context-resolver.ts"

const model = { id: "claude-opus-5-5", providerID: "anthropic" }
// 실제 opencode serve의 메시지 형식은 transcript.test.ts를 참조한다. 토큰 필드는 @opencode/schema의 TokenUsage를 따른다.
const assistant = {
  id: "msg_a1",
  type: "assistant",
  agent: "build",
  model,
  time: { created: 1, completed: 2 },
  content: [{ type: "text", text: "Done" }],
  tokens: { input: 10, output: 20, reasoning: 30, cache: { read: 40, write: 50 } },
}
const latest = {
  ...assistant,
  id: "msg_a2",
  tokens: { input: 2, output: 3, reasoning: 5, cache: { read: 11, write: 7 } },
}

describe("session context resolution", () => {
  test("uses every token field from the last measured assistant message", () => {
    const user = { id: "msg_u2", type: "user", text: "Next", time: { created: 3 } }
    expect(resolveParentContextTokens([assistant, latest, user])).toBe(28)
  })

  test("reports no context usage without a positive assistant total", () => {
    expect(resolveParentContextTokens([])).toBeUndefined()
    expect(resolveParentContextTokens([{ ...assistant, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }])).toBeUndefined()
  })

  test("requires a cache read on an assistant message rather than a cache write", () => {
    const writeOnly = { ...latest, tokens: { ...latest.tokens, cache: { read: 0, write: 7 } } }
    expect(resolveParentCacheReusable([assistant, writeOnly])).toBe(true)
    expect(resolveParentCacheReusable([writeOnly])).toBe(false)
    expect(resolveParentCacheReusable([])).toBe(false)
  })

  test("prefers the explicit session model and keeps its thinking variant", () => {
    expect(resolveMemorySessionModel({ model: { providerID: "openai", id: "gpt-6-luna", variant: "high" } }, [assistant]))
      .toEqual({ provider: "openai", id: "gpt-6-luna", thinking: "high" })
  })

  test("falls back to the last assistant model without an explicit session model", () => {
    const last = { ...latest, model: { providerID: "openai", id: "gpt-6-luna" } }
    expect(resolveMemorySessionModel({}, [assistant, last])).toEqual({ provider: "openai", id: "gpt-6-luna" })
  })

  test("rejects missing or malformed model refs without a fallback", () => {
    for (const info of [undefined, null, "nope", [], {}, { model: undefined }, { model: { providerID: "anthropic" } }, { model: { id: "claude-opus-5-5" } }, { model: { providerID: "", id: "x" } }, { model: { providerID: "x", id: "" } }, { model: { providerID: 1, id: 2 } }]) {
      expect(resolveMemorySessionModel(info, [])).toBeUndefined()
    }
  })
})
