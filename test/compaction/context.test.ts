import { describe, expect, test } from "bun:test"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { currentBoot } from "../../src/goal/store"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"
import type { ServerEvent, SessionGenerateInput, SessionGenerateResult, SessionHookInput, SessionInfo } from "../helpers/fake-context"

// 사건과 훅 모양은 opencode 2.5.1에서 본 것이다(1단계 실측): `session.step.ended`는 `tokens: { input, output, reasoning, cache: { read,
// write } }`를 싣는다. 자동 압축의 사용량은 senpi `calculateContextTokens`처럼 직전 응답의 output과 reasoning까지 더한 값이다
// (opencode는 reasoning을 다음 요청에 다시 보낸다: gpt-6-luna 실측에서 다음 턴 입력이 reasoning만큼 늘었다). 도구 결과는
// `id` 없는 `tool` 메시지의 `tool-result` part이다. 플러그인 압축은 훅 전에 `session.compaction.started`를 `reason: "manual"`과 그 inbox
// 항목의 `inputID`로 낸다. 큐의 항목을 취소하면 `session.inbox.cancelled`(`inboxID`)만 나온다(QA E78 실측).
const MODEL = { id: "gpt-6-luna", providerID: "openai" }

async function plugin(window: number, output: number) {
  const host = createFakeServerContext()
  host.setSession("top", { id: "top" } as SessionInfo)
  host.setModels([{ ...MODEL, limit: { context: window, output }, settings: {} }] as never)
  const setup = await setupPlugin(host.context, { boot: currentBoot(), warn: (error) => { throw error }, clock: host.clock, log: () => {} })
  await setup.stopLsp?.()
  const prompts: string[] = []
  host.setGenerate(async (input: SessionGenerateInput) => {
    prompts.push(input.prompt)
    return { text: "<summary>S</summary>", tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0 } as SessionGenerateResult
  })
  return { host, prompts }
}

type Host = Awaited<ReturnType<typeof plugin>>["host"]
const text = (id: string, role: string, value: string) => ({ id, role, content: [{ type: "text", text: value }] })
const read = (n: number, size: number) => [
  { id: `a${n}`, role: "assistant", content: [{ type: "tool-call", id: `c${n}`, name: "read", input: { path: `/f${n}` } }] },
  { role: "tool", content: [{ type: "tool-result", id: `c${n}`, name: "read", result: { type: "text", value: "r".repeat(size) } }] },
  text(`d${n}`, "assistant", "DONE"),
  text(`u${n + 1}`, "user", `turn ${n + 1}`),
]
const context = (messages: object[]) =>
  ({ sessionID: "top", agent: "build", model: MODEL, system: [{ type: "text", text: "SYS" }], messages, tools: {}, options: {} }) as unknown as SessionHookInput<"context">
const stepEnded = (input: number, output = 10, reasoning = 0) =>
  ({ type: "session.step.ended", id: "evt", created: 0, data: { sessionID: "top", tokens: { input, output, reasoning, cache: { read: 0, write: 0 } } } }) as unknown as ServerEvent
const ended = { type: "session.compaction.ended", id: "evt", created: 0, data: { sessionID: "top", reason: "manual" } } as unknown as ServerEvent
const prompt = (value: string) => ({ sessionID: "top", messageID: "m", prompt: { text: value }, delivery: "steer" }) as unknown as SessionHookInput<"prompt">
const compactPrompt = async (host: Host, prompts: string[]) => {
  await host.deliver({
    type: "session.compaction.started", id: "evt", created: 0, data: { sessionID: "top", reason: "manual", inputID: `msg_compact${host.compacts.length}` },
  } as unknown as ServerEvent)
  await host.fire("compaction", { ...context([text("u1", "user", "hi"), text("a1", "assistant", "OK")]), result: undefined } as never)
  return prompts.at(-1) ?? ""
}

describe("compaction triggers and context", () => {
  test("input over the adaptive threshold compacts with the proactive instructions, and the hard limit with the emergency ones", async () => {
    // given
    const below = await plugin(128_000, 8_000)
    const over = await plugin(128_000, 8_000)
    const hard = await plugin(128_000, 8_000)
    const longReply = await plugin(128_000, 8_000)
    for (const { host } of [below, over, hard, longReply]) await host.fire("context", context([text("u0", "user", "hi")]))
    await below.host.deliver(stepEnded(72_000))
    await over.host.deliver(stepEnded(75_000))
    await hard.host.deliver(stepEnded(110_000))
    // 직전 응답의 output과 reasoning이 길다. 둘 다 다음 요청의 문맥에 들어간다
    await longReply.host.deliver(stepEnded(60_000, 7_500, 7_500))

    // when
    await below.host.fire("prompt", prompt("word ".repeat(1_800)))
    await over.host.fire("prompt", prompt("word ".repeat(1_800)))
    await hard.host.fire("prompt", prompt("word ".repeat(1_800)))
    await longReply.host.fire("prompt", prompt("word ".repeat(1_800)))

    // then
    expect(below.host.compacts).toHaveLength(0)
    expect(over.host.compacts).toEqual([{ sessionID: "top" }])
    expect(longReply.host.compacts).toEqual([{ sessionID: "top" }])
    expect(await compactPrompt(over.host, over.prompts)).toContain("<custom-instructions>\nProactively compact before the next agent turn.\n</custom-instructions>")
    expect(await compactPrompt(hard.host, hard.prompts)).toContain("<custom-instructions>\nEMERGENCY: hard context limit reached.")
  })

  test("idle over the threshold compacts once after the execution ends, and a compaction in flight is not requested again", async () => {
    // given: opencode는 idle 훅 뒤에 입력이 없으면 실행을 끝내고 `session.execution.succeeded`를 낸다. 훅 안에서 넣은 압축은 돌지 않았다(QA E69 실측).
    const { host, prompts } = await plugin(32_000, 4_000)
    const succeeded = { type: "session.execution.succeeded", id: "evt", created: 0, data: { sessionID: "top" } } as unknown as ServerEvent
    await host.fire("context", context([text("u0", "user", "hi")]))
    await host.deliver(stepEnded(17_000))

    // when: idle 훅
    await host.fire("experimental.idle", { sessionID: "top", background: [] } as never)

    // then: 실행이 끝나기 전에는 요청하지 않는다
    expect(host.compacts).toHaveLength(0)

    // when: 실행이 끝나고, 다음 실행도 idle에서 끝난다
    await host.deliver(succeeded)
    await host.fire("experimental.idle", { sessionID: "top", background: [] } as never)
    await host.deliver(succeeded)

    // then
    expect(host.compacts).toHaveLength(1)
    expect(await compactPrompt(host, prompts)).toContain("Proactively compact at idle before the next agent turn, while the user is not waiting.")
  })

  test("a queued plugin compaction that the user cancels no longer blocks the next automatic compaction", async () => {
    // given: 입력 때 임계로 플러그인이 압축을 큐에 넣었다
    const { host, prompts } = await plugin(128_000, 8_000)
    const cancelled = (inboxID: string) =>
      ({ type: "session.inbox.cancelled", id: "evt", created: 0, data: { sessionID: "top", inboxID } }) as unknown as ServerEvent
    await host.fire("context", context([text("u0", "user", "hi")]))
    await host.deliver(stepEnded(75_000))
    await host.fire("prompt", prompt("word ".repeat(1_800)))

    // when: 다른 항목(큐의 사용자 메시지)과 그 압축 항목을 취소하고, opencode 자체 자동 압축이 돈 뒤 다시 임계를 넘는다
    await host.deliver(cancelled("msg_user1"))
    await host.deliver(stepEnded(75_000))
    await host.fire("prompt", prompt("word ".repeat(1_800)))
    const whilePending = host.compacts.length
    await host.deliver(cancelled("msg_compact1"))
    await host.deliver({ type: "session.compaction.started", id: "evt", created: 0, data: { sessionID: "top", reason: "auto" } } as unknown as ServerEvent)
    await host.deliver({ ...ended, data: { sessionID: "top", reason: "auto" } } as unknown as ServerEvent)
    await host.deliver(stepEnded(75_000))
    await host.fire("prompt", prompt("word ".repeat(1_800)))

    // then: 기다리는 동안은 다시 요청하지 않고, 취소 뒤에는 플러그인 자동 압축이 다시 돈다
    expect(whilePending).toBe(1)
    expect(host.compacts).toHaveLength(2)
    expect(await compactPrompt(host, prompts)).toContain("<custom-instructions>\nProactively compact before the next agent turn.\n</custom-instructions>")
  })

  test("cancelling the queued plugin compaction reopens the automatic trigger even when no compaction runs after it", async () => {
    // given: 입력 때 임계로 플러그인이 압축을 큐에 넣었다
    const { host, prompts } = await plugin(128_000, 8_000)
    await host.fire("context", context([text("u0", "user", "hi")]))
    await host.deliver(stepEnded(75_000))
    await host.fire("prompt", prompt("word ".repeat(1_800)))

    // when: E78 실측 순서이다. 그 항목을 취소하고, 압축 없이 다음 응답이 끝난 뒤 다시 임계를 넘는 입력이 온다
    await host.deliver({ type: "session.inbox.cancelled", id: "evt", created: 0, data: { sessionID: "top", inboxID: "msg_compact1" } } as unknown as ServerEvent)
    await host.deliver(stepEnded(75_000))
    await host.fire("prompt", prompt("word ".repeat(1_800)))

    // then: 플러그인이 새 압축을 요청한다
    expect(host.compacts).toHaveLength(2)
    expect(await compactPrompt(host, prompts)).toContain("<custom-instructions>\nProactively compact before the next agent turn.\n</custom-instructions>")
  })

  test("an oversized tool result is projected when it is admitted, but a Code Mode inner call is left alone", async () => {
    // given
    const { host } = await plugin(200_000, 32_000)
    const after = (codemode: boolean) => ({
      tool: "read", codemode, sessionID: "top", agent: "build", messageID: "m", id: "c", input: {}, status: "completed",
      result: { output: "x", content: `${"a".repeat(80_000)}${"z".repeat(80_000)}` },
    }) as unknown as ToolHooks["execute.after"]
    const outer = after(false)
    const inner = after(true)

    // when
    await host.fireTool("execute.after", outer)
    await host.fireTool("execute.after", inner)

    // then
    const projected = outer.status === "completed" ? outer.result.content : undefined
    expect(JSON.stringify(projected)).toContain("[tool result projected: kept")
    expect(inner.status === "completed" ? inner.result.content : undefined).toBe(`${"a".repeat(80_000)}${"z".repeat(80_000)}`)
  })

  test("old tool results are cleared once usage passes half the window, the frontier survives in storage, and compaction resets it", async () => {
    // given
    const { host } = await plugin(100_000, 8_000)
    const messages = [text("u0", "user", "start"), ...[0, 1, 2, 3, 4, 5].flatMap((n) => read(n, 40_000))]
    const event = context(messages)

    // when
    await host.fire("context", event)
    const stored = host.store.get("compaction-reduction:top")
    await host.deliver(ended)

    // then
    expect(JSON.stringify(event.messages)).toContain("[tool result cleared]")
    expect(stored).toMatchObject({ engaged: true })
    expect(host.store.has("compaction-reduction:top")).toBe(false)
  })

  test("after an accepted compaction the next prompt restores the files and skills used before it, once, minus what the tail kept", async () => {
    // given
    const { host } = await plugin(200_000, 32_000)
    const done = (tool: string, input: object) => ({
      tool, codemode: false, sessionID: "top", agent: "build", messageID: "m", id: tool, input, status: "completed", result: { output: "ok" },
    }) as unknown as ToolHooks["execute.after"]
    await host.fireTool("execute.after", done("read", { path: "/repo/a.ts" }))
    await host.fireTool("execute.after", done("edit", { path: "/repo/a.ts" }))
    await host.fireTool("execute.after", done("read", { path: "/repo/kept.ts" }))
    await host.fireTool("execute.after", done("patch", { patchText: "*** Begin Patch\n*** Update File: /repo/b.ts\n@@\n-x\n+y\n*** End Patch" }))
    await host.fireTool("execute.after", done("skill", { id: "git" }))
    await host.fire("context", context([text("u0", "user", "hi")]))
    await host.fire("compaction", context([text("u1", "user", "word ".repeat(30_000)), text("a1", "assistant", "see /repo/kept.ts")]) as never)
    await host.deliver(ended)

    // when
    const first = prompt("next")
    const second = prompt("again")
    await host.fire("prompt", first)
    await host.fire("prompt", second)
    const event = context([{ ...text("u2", "user", "next"), metadata: first.metadata }])
    await host.fire("context", event)

    // then
    const restored = String(first.metadata?.["compaction.post-compact-restoration"])
    expect(restored).toContain('<file label="/repo/a.ts">/repo/a.ts (read, edit)</file>')
    expect(restored).toContain('<file label="/repo/b.ts">/repo/b.ts (edit)</file>')
    expect(restored).toContain('<skill label="git">git</skill>')
    expect(restored).not.toContain("/repo/kept.ts")
    expect(second.metadata).toBeUndefined()
    expect(event.messages.map((message) => message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""))).toEqual(["next", restored])
  })

  test("a context over 95% of the prompt window is truncated and hands off to an emergency compaction", async () => {
    // given
    const { host, prompts } = await plugin(32_000, 4_000)
    const event = context([text("u0", "user", "read them"), ...[0, 1, 2].flatMap((n) => read(n, 40_000).slice(0, 2)), text("u9", "user", "go")])

    // when
    await host.fire("context", event)

    // then
    expect(JSON.stringify(event.messages)).toContain("<truncated:40000 bytes original")
    expect(host.compacts).toHaveLength(1)
    expect(await compactPrompt(host, prompts)).toContain("<custom-instructions>\nEMERGENCY: hard context limit reached.")
  })
})
