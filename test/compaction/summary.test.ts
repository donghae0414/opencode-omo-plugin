import { describe, expect, test } from "bun:test"
import { currentBoot } from "../../src/goal/store"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"
import type { FakeServerHarness, ServerEvent, SessionGenerateInput, SessionGenerateResult, SessionHookInput, SessionInfo } from "../helpers/fake-context"

// 훅과 API 모양은 opencode 2.5.1에서 본 것이다(1단계 실측 M1-M4): `compaction` 훅 메시지는 저장 메시지 `id`를 갖고, 첫 메시지가
// 앞 압축의 checkpoint이면 그 `metadata`에 앞 `result.metadata`가 있다. `session.generate`는 세션 system·도구·기록 뒤에 프롬프트를
// 붙인 요청으로 `generate` 훅을 부르고 `{ text, tokens, cost }`를 돌려준다. `session.compact`의 압축은 control 항목이라 훅 전에
// `session.compaction.started`를 `reason: "manual"`과 그 inbox 항목의 `inputID`로 낸다(opencode `core/src/session/runner/llm.ts:123`, QA E70·E77·E78 실측).
// 가짜 호스트의 `session.compact`는 n번째 새 항목으로 `msg_compact<n>`을 돌려주고, 기다리는 항목이 있으면 그 항목을 돌려준다. 자동 압축은 훅 전에
// `reason: "auto"`를 낸다(`core/src/session/compaction.ts:334-335`).
const MODEL = { id: "gpt-6-luna", providerID: "openai" }
const TOOL = { description: "tool", input: {} }
const SUMMARY = "<task-intent>INTENT-1</task-intent>\n<summary>\n## 1. User Requests (Verbatim)\n- fix it\n</summary>"

type Compaction = SessionHookInput<"compaction">
type Generate = SessionHookInput<"generate">
const text = (id: string | undefined, role: string, value: string) => ({ ...(id ? { id } : {}), role, content: [{ type: "text", text: value }] })
const history = () => [
  text("u1", "user", "fix it"),
  { id: "a1", role: "assistant", content: [{ type: "tool-call", id: "c1", name: "read", input: { path: "/a" } }] },
  { role: "tool", content: [{ type: "tool-result", id: "c1", name: "read", result: { type: "text", value: "file a" } }] },
  text("a2", "assistant", "DONE"),
  text("u2", "user", "and more"),
  text("a3", "assistant", "OK"),
]
/** 남길 꼬리(20,000 토큰)를 넘는 기록이다. 수동 압축은 senpi처럼 이런 기록에서만 요약한다. */
const longHistory = () => history().map((message) => ("id" in message && message.id === "a2" ? text("a2", "assistant", "word ".repeat(20_000)) : message))

async function plugin(models: object[] = [{ ...MODEL, limit: { context: 400_000, output: 128_000 }, settings: {} }]) {
  const host = createFakeServerContext()
  const warnings: unknown[] = []
  host.setSession("top", { id: "top" } as SessionInfo)
  host.setModels(models as never)
  const setup = await setupPlugin(host.context, {
    boot: currentBoot(), warn: (error) => void warnings.push(error), clock: host.clock, log: () => {},
  })
  await setup.stopLsp?.()
  const generated: Generate[] = []
  // 실제 `session.generate`처럼 세션 기록과 도구 뒤에 프롬프트를 붙여 `generate` 훅을 부른다.
  const respond = (reply: (request: Generate) => Promise<string>) => host.setGenerate(async (input: SessionGenerateInput) => {
    const request = {
      sessionID: input.sessionID, agent: "build", model: MODEL, system: [{ type: "text", text: "SYS" }],
      messages: [...history(), text(undefined, "user", input.prompt)], tools: { read: TOOL, edit: TOOL }, options: {},
    } as unknown as Generate
    await host.fire("generate", request)
    generated.push(request)
    return { text: await reply(request), tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0 } as SessionGenerateResult
  })
  respond(async () => SUMMARY)
  return { host, warnings, generated, respond }
}

const compaction = (messages: object[] = history(), model = MODEL) =>
  ({ sessionID: "top", agent: "build", model, system: [], messages, tools: {}, options: {} }) as unknown as Compaction
const promptOf = (request: Generate | undefined) => request?.messages.at(-1)?.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") ?? ""
const started = (reason: string, inputID?: string) =>
  ({ type: "session.compaction.started", id: "evt", created: 0, data: { sessionID: "top", reason, ...(inputID ? { inputID } : {}) } }) as unknown as ServerEvent
const compactCommand = (host: FakeServerHarness) => host.commands().find((command) => command.name === "compact")!

describe("compaction summary", () => {
  test("a split turn is summarized as senpi core does: the history before the turn with the default prompt, the turn prefix with the turn-prefix prompt", async () => {
    // given
    const { host, generated } = await plugin()
    const event = compaction()

    // when
    await host.fire("compaction", event)

    // then
    // 꼬리는 마지막 턴의 응답(a3)부터이다. 기록만 기본 프롬프트로 요약하면 모델이 열린 질문에 답했고(QA E68), 둘을 턴 앞부분 프롬프트
    // 하나로 요약하면 앞 기록이 빠졌다(QA E68). 그래서 senpi 코어처럼 두 요청이다.
    const part = "## 1. User Requests (Verbatim)\n- fix it"
    expect(event.result).toEqual({ summary: `${part}\n\n---\n\n**Turn Context (split turn):**\n\n${part}`, metadata: { keepID: "a3", taskIntent: "INTENT-1" } })
    const [historyRequest, prefixRequest] = generated
    expect(generated).toHaveLength(2)
    expect(historyRequest!.messages.slice(0, -1)).toEqual(history().slice(0, 4) as never)
    expect(promptOf(historyRequest).startsWith("[USER]\n[INTERNAL COMPACTION INSTRUCTION: NOT CONVERSATION HISTORY]")).toBe(true)
    expect(prefixRequest!.messages.slice(0, -1)).toEqual(history().slice(4, 5) as never)
    expect(promptOf(prefixRequest).startsWith("[USER]\n[INTERNAL TURN-PREFIX SUMMARY INSTRUCTION: NOT CONVERSATION HISTORY]")).toBe(true)
    expect(historyRequest!.tools).toEqual({})
  })

  test("the next compaction updates the previous summary with the inherited task-intent, and /compact instructions apply once", async () => {
    // given
    const { host, generated } = await plugin()
    const checkpoint = { id: "cp", role: "user", metadata: { keepID: "a3", taskIntent: "INTENT-1" },
      content: [{ type: "text", text: "<conversation-checkpoint>\nhistory\n<summary>\nOLD SUMMARY\n</summary>\n<recent-context>\n</recent-context>\n</conversation-checkpoint>" }] }
    // 꼬리는 u4(턴의 시작)부터이므로 턴을 나누지 않는다.
    const messages = [checkpoint, text("u3", "user", "next"), text("a4", "assistant", "DONE"), text("u4", "user", `last ${"word ".repeat(20_000)}`), text("a5", "assistant", "OK")]

    // when
    await compactCommand(host).execute({ sessionID: "top", prompt: { text: "keep ZULU-5521" } } as never)
    await host.deliver(started("manual", "msg_compact1"))
    await host.fire("compaction", compaction(messages))
    await host.fire("compaction", compaction(messages))

    // then
    expect(host.compacts).toEqual([{ sessionID: "top" }])
    const [first, second] = generated.map(promptOf)
    expect(first).toContain("<previous-summary>\nOLD SUMMARY\n</previous-summary>")
    expect(first).toContain("<task-intent>\nINTENT-1\nImmutable provenance of the original task.")
    expect(first).toContain("<custom-instructions>\nkeep ZULU-5521\n</custom-instructions>")
    expect(second).not.toContain("<custom-instructions>")
  })

  test("the tail kept by the previous compaction is summarized again, also when the new tail splits the first turn after the checkpoint", async () => {
    // given: opencode는 앞 꼬리를 checkpoint의 `<recent-context>`에 텍스트로 둔다(to-llm-message.ts:349-355). 새 꼬리는 첫 턴의 응답(a4)부터이다
    const { host, generated } = await plugin()
    const checkpoint = { id: "cp", role: "user", metadata: { keepID: "a2", taskIntent: "INTENT-1" },
      content: [{ type: "text", text: "<conversation-checkpoint>\nhistory\n\n<summary>\nOLD SUMMARY\n</summary>\n\n<recent-context>\nuser: remember BRAVO-2290\nassistant: OK\n</recent-context>\n</conversation-checkpoint>" }] }
    const event = compaction([checkpoint, text("u3", "user", "next"), text("a4", "assistant", "word ".repeat(20_000)), text("a5", "assistant", "OK")])

    // when
    await host.fire("compaction", event)

    // then: 갱신 요청이 앞 꼬리를 요약하고, 턴 앞부분은 따로 요약한다
    const [update, prefix] = generated
    expect(generated).toHaveLength(2)
    expect(promptOf(update)).toContain("<previous-summary>\nOLD SUMMARY\n</previous-summary>")
    expect(JSON.stringify(update!.messages.slice(0, -1))).toContain("remember BRAVO-2290")
    expect(prefix!.messages.slice(0, -1)).toEqual([text("u3", "user", "next")] as never)
    expect(event.result?.metadata).toEqual({ keepID: "a4", taskIntent: "INTENT-1" })
  })

  test("a reply without a <summary> block is stored as the summary as senpi does, and an empty reply is asked again once, then left to opencode", async () => {
    // given: 실제 서버에서 모델이 요약 대신 대화를 이어 답한 응답이다(QA E68 실측: "I’ll remember **ALPHA-4410** for later in this conversation.").
    // 빈 응답은 senpi가 적은 실측이다(speculative.ts:446-455: 정상 stop이지만 텍스트가 없는 응답).
    const chat = "I’ll remember **ALPHA-4410** for later in this conversation."
    const messages = [text("u3", "user", "next"), text("a4", "assistant", "DONE"), text("u4", "user", `last ${"word ".repeat(20_000)}`), text("a5", "assistant", "OK")]
    const tagless = await plugin()
    tagless.respond(async () => `<task-intent>INTENT-2</task-intent>\n${chat}`)
    const empty = await plugin()
    empty.respond(async () => "")
    const taglessEvent = compaction(messages)
    const emptyEvent = compaction(messages)

    // when
    await tagless.host.fire("compaction", taglessEvent)
    await empty.host.fire("compaction", emptyEvent)

    // then
    expect(taglessEvent.result).toEqual({ summary: chat, metadata: { keepID: "u4", taskIntent: "INTENT-2" } })
    expect(tagless.host.generates).toHaveLength(1)
    expect(tagless.warnings).toEqual([])
    expect(emptyEvent.result).toBeUndefined()
    expect(empty.host.generates).toHaveLength(2)
    expect(empty.warnings.map(String).some((warning) => warning.includes("compaction summary was empty"))).toBe(true)
  })

  test("a native-compaction model and a tripped breaker leave the summary to opencode, but a manual compaction still tries", async () => {
    // given
    const native = await plugin([{ ...MODEL, limit: { context: 400_000, output: 128_000 }, settings: { compaction: { type: "native" } } }])
    const failing = await plugin()
    failing.respond(async () => {
      throw new Error("Invalid request: tools.0.function.parameters must be an object")
    })
    const nativeEvent = compaction()

    // when
    await native.host.fire("compaction", nativeEvent)
    await failing.host.deliver(started("auto"))
    for (let attempt = 0; attempt < 4; attempt++) await failing.host.fire("compaction", compaction())
    const automatic = failing.host.generates.length
    await compactCommand(failing.host).execute({ sessionID: "top", prompt: { text: "" } } as never)
    await failing.host.deliver(started("manual", "msg_compact1"))
    await failing.host.fire("compaction", compaction(longHistory()))

    // then
    expect(nativeEvent.result).toBeUndefined()
    expect(native.host.generates).toHaveLength(0)
    expect(automatic).toBe(3)
    expect(failing.host.generates).toHaveLength(4)
  })

  test("/compact instructions wait for the manual compaction: an opencode auto compaction that runs first does not take them", async () => {
    // given
    const { host, generated } = await plugin()
    await compactCommand(host).execute({ sessionID: "top", prompt: { text: "keep ZULU-5521" } } as never)

    // when: opencode의 턴 안 자동 압축이 플러그인 압축보다 먼저 돈다
    await host.deliver(started("auto"))
    await host.fire("compaction", compaction(longHistory()))
    const automatic = generated.length
    await host.deliver({ type: "session.compaction.ended", id: "evt", created: 0, data: { sessionID: "top", reason: "auto" } } as unknown as ServerEvent)
    await host.deliver(started("manual", "msg_compact1"))
    await host.fire("compaction", compaction(longHistory()))

    // then
    const prompts = generated.map(promptOf)
    expect(prompts.slice(0, automatic).some((prompt) => prompt.includes("<custom-instructions>"))).toBe(false)
    expect(prompts.slice(automatic).some((prompt) => prompt.includes("<custom-instructions>\nkeep ZULU-5521\n</custom-instructions>"))).toBe(true)
  })

  test("a failed manual compaction drops only its own request: /compact typed while it ran still reaches the next one", async () => {
    // given: 첫 `/compact`의 압축이 도는 동안 사용자가 다른 지시문으로 `/compact`를 다시 입력한다
    const { host, generated } = await plugin()
    await compactCommand(host).execute({ sessionID: "top", prompt: { text: "keep ALPHA-1" } } as never)
    await host.deliver(started("manual", "msg_compact1"))
    await compactCommand(host).execute({ sessionID: "top", prompt: { text: "keep BRAVO-2" } } as never)

    // when: 첫 압축이 실패하고(opencode는 그 항목의 `inputID`를 싣는다), 두 번째 항목이 돈다
    await host.deliver({
      type: "session.compaction.failed", id: "evt", created: 0,
      data: { sessionID: "top", reason: "manual", inputID: "msg_compact1", error: { type: "compaction.failed", message: "boom" } },
    } as unknown as ServerEvent)
    await host.deliver(started("manual", "msg_compact2"))
    await host.fire("compaction", compaction(longHistory()))

    // then
    expect(host.compacts).toHaveLength(2)
    expect(generated.map(promptOf).some((prompt) => prompt.includes("<custom-instructions>\nkeep BRAVO-2\n</custom-instructions>"))).toBe(true)
  })

  test("an Anthropic Messages model keeps only the tools that the summarized messages called, as senpi summaryReplayTools does", async () => {
    // given
    const claude = { id: "claude-sonnet-5", providerID: "anthropic" }
    const { host, generated } = await plugin([{ ...claude, limit: { context: 400_000, output: 128_000 }, settings: {} }])

    // when
    await host.fire("compaction", compaction(history(), claude))

    // then: 기록 요청은 read 결과가 있어 read만, 턴 앞부분 요청(u2)은 도구 결과가 없어 도구가 없다
    const [historyRequest, prefixRequest] = generated
    expect(generated).toHaveLength(2)
    expect(historyRequest!.tools).toEqual({ read: TOOL })
    expect(prefixRequest!.tools).toEqual({})
  })

  test("a tripped breaker releases after 60 seconds on the plugin clock, and automatic compactions summarize again", async () => {
    // given: 자동 압축 세 번이 실패해 차단이 걸린다
    const { host, respond } = await plugin()
    let fail = true
    respond(async () => {
      if (fail) throw new Error("Invalid request: tools.0.function.parameters must be an object")
      return SUMMARY
    })
    await host.deliver(started("auto"))
    for (let attempt = 0; attempt < 3; attempt++) await host.fire("compaction", compaction())
    fail = false
    const blocked = compaction()
    await host.fire("compaction", blocked)

    // when
    await host.clock.advance(60_000)
    const released = compaction()
    await host.fire("compaction", released)

    // then
    expect(blocked.result).toBeUndefined()
    expect(host.generates).toHaveLength(5)
    expect(released.result?.metadata).toEqual({ keepID: "a3", taskIntent: "INTENT-1" })
  })

  test("an unusable compaction model falls back to the session model with one warning", async () => {
    // given
    const { host, warnings, respond } = await plugin([
      { ...MODEL, limit: { context: 400_000, output: 128_000 }, settings: {} },
      { id: "gpt-6-mini", providerID: "openai", limit: { context: 400_000, output: 128_000 }, settings: {} },
    ])
    await host.fire("context", { ...compaction(), messages: [text("u1", "user", "hi")] } as never)
    const resolved: string[] = []
    respond(async (request) => {
      const resolve = { sessionID: "top", agent: "build", kind: "generate", model: MODEL } as unknown as SessionHookInput<"experimental.model.resolve">
      await host.fire("experimental.model.resolve", resolve)
      resolved.push(resolve.model.id)
      if (resolve.model.id === "gpt-6-mini") throw new Error("Model not found: openai/gpt-6-mini")
      return promptOf(request) ? SUMMARY : ""
    })
    const event = compaction(history(), { id: "gpt-6-mini", providerID: "openai" })

    // when
    await host.fire("compaction", event)
    await host.fire("compaction", compaction(history(), { id: "gpt-6-mini", providerID: "openai" }))

    // then
    expect(event.result?.summary?.startsWith("## 1. User Requests (Verbatim)\n- fix it")).toBe(true)
    // 압축마다 요청이 둘(기록, 턴 앞부분)이고, 요청마다 압축 모델로 해 보고 세션 모델로 다시 한다
    expect(resolved).toEqual(Array.from({ length: 4 }, () => ["gpt-6-mini", "gpt-6-luna"]).flat())
    expect(warnings.map(String).filter((warning) => warning.includes("gpt-6-mini is unusable"))).toHaveLength(1)
  })
})
