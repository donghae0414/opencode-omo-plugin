import { describe, expect, test } from "bun:test"
import { currentBoot } from "../../src/goal/store"
import { setupPlugin } from "../../src/server"
import { TODO_FANOUT_REMINDER } from "../../src/ultrawork/directive"
import { ULTRAWORK_MARK } from "../../src/ultrawork/inject"
import { createFakeServerContext } from "../helpers/fake-context"
import type { SessionHookInput, SessionInfo } from "../helpers/fake-context"

async function plugin(pluginOptions?: Record<string, unknown>) {
  const host = createFakeServerContext()
  host.setSession("top", { id: "top" } as SessionInfo)
  const setup = await setupPlugin({ ...host.context, ...(pluginOptions ? { options: pluginOptions } : {}) }, {
    boot: currentBoot(), warn: (error) => { throw error }, clock: host.clock,
  })
  await setup.stopLsp?.()
  return host
}

type Host = Awaited<ReturnType<typeof plugin>>

const user = (text: string, metadata?: Record<string, unknown>) =>
  ({ role: "user", content: [{ type: "text", text }], ...(metadata ? { metadata } : {}) })
const trigger = { [ULTRAWORK_MARK]: "trigger" }
const todoCall = (id: string, input: Record<string, unknown>) =>
  ({ role: "assistant", content: [{ type: "tool-call", id, name: "todo", input }] })
const todoResult = (id: string, result: Record<string, unknown> = { type: "text", value: `list ${id}` }) =>
  ({ role: "tool", content: [{ type: "tool-result", id, name: "todo", result }] })
const init = { op: "init", list: [{ phase: "Work", items: ["Do it"] }] }

async function reminded(host: Host, messages: object[]) {
  const event = {
    sessionID: "top", model: { id: "claude-opus", providerID: "anthropic" }, tools: {}, system: [], messages,
  } as unknown as SessionHookInput<"context">
  await host.fire("context", event)
  return event.messages.flatMap((message) => message.content.flatMap((part) => {
    if (part.type !== "tool-result") return []
    const value = part.result.value
    const text = typeof value === "string" ? value
      : Array.isArray(value) ? value.map((item: { text?: string }) => item.text ?? "").join("\n") : ""
    return text.includes(TODO_FANOUT_REMINDER) ? [part.id] : []
  }))
}

describe("todo fan-out reminder", () => {
  test("the first todo init after an ultrawork prompt gets the reminder at the end of its result", async () => {
    // given
    const host = await plugin()
    const messages = [user("ulw fix it", trigger), todoCall("c1", init), todoResult("c1")]

    // when
    const ids = await reminded(host, messages)

    // then
    expect(ids).toEqual(["c1"])
    const result = messages.at(-1)!.content[0] as unknown as { result: { value: string } }
    expect(result.result.value).toBe(`list c1\n\n${TODO_FANOUT_REMINDER}`)
  })

  test("only the first list-adding result gets it; a later init or append does not", async () => {
    // given
    const host = await plugin()

    // when
    const ids = await reminded(host, [
      user("ulw fix it", trigger), todoCall("c1", { op: "append", items: ["a"] }), todoResult("c1"),
      todoCall("c2", init), todoResult("c2"), todoCall("c3", { op: "append", items: ["b"] }), todoResult("c3"),
    ])

    // then
    expect(ids).toEqual(["c1"])
  })

  test("a failed todo call and a todo op that adds no task are skipped", async () => {
    // given
    const host = await plugin()

    // when
    const ids = await reminded(host, [
      user("ulw fix it", trigger),
      todoCall("c1", init), todoResult("c1", { type: "error", value: "bad list" }),
      todoCall("c2", { op: "view" }), todoResult("c2"),
      todoCall("c3", init), todoResult("c3", { type: "content", value: [{ type: "text", text: "list c3" }] }),
    ])

    // then
    expect(ids).toEqual(["c3"])
  })

  test("a todo list written before the session is armed does not count", async () => {
    // given
    const host = await plugin()

    // when
    const ids = await reminded(host, [
      user("plan it"), todoCall("c1", init), todoResult("c1"),
      user("ulw now do it", trigger), todoCall("c2", { op: "append", items: ["more"] }), todoResult("c2"),
    ])

    // then
    expect(ids).toEqual(["c2"])
  })

  test("a session without ultrawork, and a session with the keyword turned off, get nothing", async () => {
    // given
    const on = await plugin()
    const off = await plugin({ keyword_detector: { disabled_keywords: ["ultrawork"] } })

    // when
    const plain = await reminded(on, [user("fix it"), todoCall("c1", init), todoResult("c1")])
    const disabled = await reminded(off, [user("ulw fix it", trigger), todoCall("c1", init), todoResult("c1")])

    // then
    expect(plain).toEqual([])
    expect(disabled).toEqual([])
  })
})
