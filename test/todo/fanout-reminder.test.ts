import { describe, expect, test } from "bun:test"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { currentBoot } from "../../src/goal/store"
import { readSettings } from "../../src/options"
import { setupPlugin } from "../../src/server"
import { TODO_FANOUT_REMINDER, ULTRAWORK_DIRECTIVE } from "../../src/ultrawork/directive"
import { ULTRAWORK_MARK } from "../../src/ultrawork/inject"
import { createFakeServerContext } from "../helpers/fake-context"
import type { FakeServerHarness, ServerEvent, SessionHookInput, SessionInfo, SessionMessages } from "../helpers/fake-context"

type AfterExecute = ToolHooks["execute.after"]

type Session = FakeServerHarness["context"]["session"]
const logs = new WeakMap<object, string[]>()

async function plugin(pluginOptions?: Record<string, unknown>, host = createFakeServerContext(), session: Session = host.context.session) {
  host.setSession("top", { id: "top" } as SessionInfo)
  const setup = await setupPlugin({ ...host.context, session, ...(pluginOptions ? { options: pluginOptions } : {}) }, {
    boot: currentBoot(), warn: (error) => { throw error }, clock: host.clock, log: (message) => logs.get(host)!.push(message),
  })
  logs.set(host, [])
  await setup.stopLsp?.()
  return host
}

type Host = Awaited<ReturnType<typeof plugin>>

const stored = (messages: object[]) => messages as unknown as SessionMessages
const user = (text: string, metadata?: Record<string, unknown>) =>
  ({ id: `u-${text}`, type: "user", text, time: { created: 0 }, ...(metadata ? { metadata } : {}) })
const armed = [user("ulw fix it", { [ULTRAWORK_MARK]: "trigger" })]
const init = { op: "init", list: [{ phase: "Work", items: ["Do it"] }] }
const append = { op: "append", items: ["more"] }

async function todo(host: Host, input: unknown, result: Record<string, unknown> = { content: "list" }, sessionID = "top"): Promise<unknown> {
  const event = {
    tool: "todo", codemode: false, sessionID, agent: "build", messageID: "m1", id: "c1", input, status: "completed", result,
  } as unknown as AfterExecute
  await host.fireTool("execute.after", event)
  return event.status === "completed" ? event.result.content : undefined
}

const reminder = { type: "text", text: TODO_FANOUT_REMINDER }
const compaction = (type: "session.compaction.ended" | "session.compaction.failed" | "session.deleted") =>
  ({ type, id: "evt_1", created: 0, data: { sessionID: "top", reason: "auto" } }) as unknown as ServerEvent

describe("todo fan-out reminder", () => {
  test("the first todo init in an armed session gets the reminder as a separate block after the unchanged text", async () => {
    // given
    const host = await plugin()
    host.setMessages("top", stored(armed))

    // when
    const first = await todo(host, init, { content: "list 1" })
    const second = await todo(host, append, { content: "list 2" })

    // then
    expect(first).toEqual([{ type: "text", text: "list 1" }, reminder])
    expect(second).toBe("list 2")
    expect(logs.get(host)).toHaveLength(1)
    expect(JSON.parse(logs.get(host)![0]!.slice(logs.get(host)![0]!.indexOf("{")))).toEqual({ sessionID: "top", op: "init" })
  })

  test("content blocks and an output-only result keep their content before the reminder block", async () => {
    // given
    const blocks = await plugin()
    const output = await plugin()
    blocks.setMessages("top", stored(armed))
    output.setMessages("top", stored(armed))

    // when
    const fromBlocks = await todo(blocks, init, { content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] })
    const fromOutput = await todo(output, append, { output: { phases: 1 } })

    // then
    expect(fromBlocks).toEqual([{ type: "text", text: "a" }, { type: "text", text: "b" }, reminder])
    expect(fromOutput).toEqual([{ type: "text", text: '{"phases":1}' }, reminder])
  })

  test("a failed call, a todo op that adds no task, and another tool get nothing and keep the reminder for later", async () => {
    // given
    const host = await plugin()
    host.setMessages("top", stored(armed))
    const failed = {
      tool: "todo", codemode: false, sessionID: "top", agent: "build", messageID: "m1", id: "c1", input: init,
      status: "error", error: new Error("bad list"),
    } as unknown as AfterExecute

    // when
    await host.fireTool("execute.after", failed)
    const view = await todo(host, { op: "view" })
    const other = { ...failed, tool: "read", status: "completed", result: { content: "file" } } as unknown as AfterExecute
    await host.fireTool("execute.after", other)
    const later = await todo(host, init)

    // then
    expect(failed.status === "error" && failed.error.message).toBe("bad list")
    expect(view).toBe("list")
    expect(other.status === "completed" && other.result.content).toBe("file")
    expect(later).toEqual([{ type: "text", text: "list" }, reminder])
  })

  test("a session is armed by its ultrawork mark or by a stored directive body, and not otherwise", async () => {
    // given
    const plain = await plugin()
    const pasted = await plugin()
    const skill = await plugin()
    const disabled = await plugin({ keyword_detector: { disabled_keywords: ["ultrawork"] } })
    plain.setMessages("top", stored([user("fix it")]))
    pasted.setMessages("top", stored([user("pasted", { [ULTRAWORK_MARK]: "pasted" })]))
    skill.setMessages("top", stored([
      user("fix it"), { id: "s1", type: "skill", skill: "ultrawork", name: "ultrawork", text: ULTRAWORK_DIRECTIVE, time: { created: 0 } },
    ]))
    disabled.setMessages("top", stored(armed))

    // when
    const results = await Promise.all([plain, pasted, skill, disabled].map((host) => todo(host, init)))

    // then
    expect(results).toEqual(["list", [{ type: "text", text: "list" }, reminder], [{ type: "text", text: "list" }, reminder], "list"])
  })

  test("a stored directive body arms the session only from a tool result, not from a tool input or metadata", async () => {
    // given
    const tool = (input: object, text: string, metadata: object = {}) => ({
      id: "a1", type: "assistant", time: { created: 0 },
      content: [{ type: "tool", id: "t1", name: "write", time: { created: 0 },
        state: { status: "completed", input, content: [{ type: "text", text }], metadata } }],
    })
    const [input, metadata, result] = await Promise.all([plugin(), plugin(), plugin()])
    input.setMessages("top", stored([user("fix it"), tool({ path: "notes.md", content: ULTRAWORK_DIRECTIVE }, "Wrote notes.md")]))
    metadata.setMessages("top", stored([user("fix it"), tool({ path: "notes.md" }, "Wrote notes.md", { preview: ULTRAWORK_DIRECTIVE })]))
    result.setMessages("top", stored([user("fix it"), tool({ path: "SKILL.md" }, ULTRAWORK_DIRECTIVE)]))

    // when
    const results = await Promise.all([input, metadata, result].map((host) => todo(host, init)))

    // then
    expect(results).toEqual(["list", "list", [{ type: "text", text: "list" }, reminder]])
  })

  test("a stored assistant text with the directive body arms the session, and a reasoning text does not", async () => {
    // given
    const assistant = (type: "text" | "reasoning") => ({
      id: "a1", type: "assistant", time: { created: 0 }, content: [{ type, id: "p1", text: ULTRAWORK_DIRECTIVE, time: { created: 0 } }],
    })
    const [text, reasoning] = await Promise.all([plugin(), plugin()])
    text.setMessages("top", stored([user("fix it"), assistant("text")]))
    reasoning.setMessages("top", stored([user("fix it"), assistant("reasoning")]))

    // when
    const results = await Promise.all([text, reasoning].map((host) => todo(host, init)))

    // then
    expect(results).toEqual([[{ type: "text", text: "list" }, reminder], "list"])
  })

  test("todo_fanout_reminder: false turns off only the fan-out reminder, and the ultrawork keyword still works", async () => {
    // given
    const host = await plugin({ todo_fanout_reminder: false })
    host.setMessages("top", stored(armed))
    const prompt = { sessionID: "top", messageID: "m", prompt: { text: "ulw fix it" }, delivery: "steer" } as unknown as SessionHookInput<"prompt">

    // when
    await host.fire("prompt", prompt)
    const result = await todo(host, init)

    // then
    expect(prompt.metadata).toEqual({ [ULTRAWORK_MARK]: "trigger" })
    expect(result).toBe("list")
  })

  test("a malformed todo_fanout_reminder is reported and the reminder stays on", () => {
    // given
    const problems: string[] = []

    // when
    const settings = readSettings({ todo_fanout_reminder: "off" }, (problem) => problems.push(problem))

    // then
    expect(settings.todoFanoutReminder).toBe(true)
    expect(problems).toEqual(['option "todo_fanout_reminder" must be true or false'])
  })

  test("a finished compaction lets the next todo list get the reminder again; a failed one does not", async () => {
    // given
    const host = await plugin()
    host.setMessages("top", stored(armed))
    await todo(host, init)

    // when
    await host.deliver(compaction("session.compaction.failed"))
    const afterFailed = await todo(host, append)
    await host.deliver(compaction("session.compaction.ended"))
    const afterEnded = await todo(host, append)

    // then
    expect(afterFailed).toBe("list")
    expect(afterEnded).toEqual([{ type: "text", text: "list" }, reminder])
  })

  test("deleting the session lets the next todo list get the reminder again", async () => {
    // given
    const host = await plugin()
    host.setMessages("top", stored(armed))
    await todo(host, init)
    const before = await todo(host, append)

    // when
    await host.deliver(compaction("session.deleted"))
    const after = await todo(host, append)

    // then
    expect(before).toBe("list")
    expect(after).toEqual([{ type: "text", text: "list" }, reminder])
  })

  test("two todo lists that read the history at the same time give the reminder to one result only", async () => {
    // given
    const fake = createFakeServerContext()
    let waiting = 0
    let release = () => {}
    const bothRead = new Promise<void>((resolve) => { release = resolve })
    const session: Session = {
      ...fake.context.session,
      context: async (input) => {
        if (++waiting === 2) release()
        await bothRead
        return fake.context.session.context(input)
      },
    }
    const host = await plugin(undefined, fake, session)
    host.setMessages("top", stored(armed))

    // when
    const results = await Promise.all([todo(host, init), todo(host, append)])

    // then
    expect(results.filter((result) => Array.isArray(result))).toEqual([[{ type: "text", text: "list" }, reminder]])
  })
})
