import { expect, test } from "bun:test"
import type { ToolContext } from "@opencode/plugin/promise/tool"
import { setupTodo } from "../../src/server.ts"
import { TODO_USAGE } from "../../src/todo/command.ts"
import type { TodoOpEntry } from "../../src/todo/state.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import type { ServerEvent, SessionInfo } from "../helpers/fake-context.ts"

const id = "s" as SessionInfo["id"]

async function fixture() {
  const host = createFakeServerContext()
  host.setSession(id, { id } as SessionInfo)
  const { reader } = await setupTodo(host.context, { boot: "test", clock: host.clock, warn: () => {} })
  await host.deliver({ type: "session.step.started", data: { sessionID: id, assistantMessageID: "a" } } as ServerEvent)
  const tool = host.tools().find(({ name }) => name === "todo")
  const command = host.commands().find(({ name }) => name === "todo")
  if (!tool || !command) throw new Error("todo is not registered")
  const run = (text: string) =>
    command.execute({ sessionID: id, prompt: { text }, delivery: "queue" } as Parameters<typeof command.execute>[0])
  const exec = (params: TodoOpEntry) => tool.execute(params, { sessionID: id, messageID: "a" } as ToolContext)
  const notices = () => host.rpcEmits.filter(({ args }) => args[0] === "notice").map(({ args }) => args[1])
  return { ...host, reader, run, exec, notices }
}

test("/todo shows the Ask/Now/Next header and the list as Markdown in a notice", async () => {
  // given
  const host = await fixture()
  await host.exec({ op: "init", list: [{ phase: "Build", items: ["Write code", "Test it"] }] })

  // when
  await host.run("")

  // then
  expect(host.notices()).toEqual([{
    sessionID: id, variant: "info", title: "Todo",
    message: "Ask: (no user request captured)\nNow: Write code (Build)\nNext: Test it (Build)\n\n# Build\n- [/] Write code\n- [ ] Test it",
  }])
})

test("/todo done fuzzy-matches a task, saves it, publishes the change, and leaves a note for the next turn", async () => {
  // given
  const host = await fixture()
  await host.exec({ op: "init", items: ["Write code", "Test it"] })

  // when
  await host.run("done write")

  // then
  expect((await host.reader.read(id)).phases).toEqual([{ name: "Tasks", tasks: [
    { content: "Write code", status: "completed" }, { content: "Test it", status: "in_progress" },
  ] }])
  expect(host.rpcEmits.filter(({ args }) => args[0] === "changed")).toHaveLength(2)
  expect(host.synthetic).toEqual([expect.objectContaining({
    sessionID: id, resume: false, text: expect.stringContaining("The user manually modified the todo list (/todo done Write code)."),
  })])
  expect(host.notices().at(-1)).toMatchObject({ message: "Marked completed: Write code" })
})

test("/todo append creates a title-cased phase, and /todo rm with no target clears the list and says so", async () => {
  // given
  const host = await fixture()

  // when
  await host.run('append "release prep" "tag the build"')
  const appended = (await host.reader.read(id)).phases
  await host.run("rm")

  // then
  expect(appended).toEqual([{ name: "Release Prep", tasks: [{ content: "Tag the build", status: "pending" }] }])
  expect((await host.reader.read(id)).phases).toEqual([])
  expect(host.synthetic.at(-1)?.text).toContain("The user intentionally cleared the todo list.")
})

test("/todo rejects an unknown verb and an unmatched task without writing", async () => {
  // given
  const host = await fixture()
  await host.exec({ op: "init", items: ["Write code"] })

  // when / then
  await expect(host.run("frobnicate")).rejects.toThrow(`Unknown /todo verb "frobnicate".\n${TODO_USAGE}`)
  await expect(host.run("start nothing like it")).rejects.toThrow('No task matched "nothing like it".')
  expect(host.synthetic).toEqual([])
  expect((await host.reader.read(id)).rev).toBe(1)
})
