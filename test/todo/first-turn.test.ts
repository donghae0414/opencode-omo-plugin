import { expect, test } from "bun:test"
import { setupTodo } from "../../src/server.ts"
import { FIRST_TURN_REMINDER } from "../../src/todo/first-turn.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import type { ServerEvent, SessionHookInput, SessionMessages } from "../helpers/fake-context.ts"

const sessionID = "s"
const stored = (...messages: object[]) => messages as unknown as SessionMessages
const user = (id: string, text: string) => ({ type: "user", id, text, time: { created: 0 } })
const synthetic = (id: string, text: string) => ({ type: "synthetic", id, text, time: { created: 0 } })
const answered = { type: "assistant", id: "a0", time: { created: 0, completed: 1 }, content: [] }
const request = (text: string, extra: SessionHookInput<"context">["messages"] = []) => ({
  sessionID, tools: { todo: { description: "", input: {} } }, system: [],
  messages: [{ role: "user", content: [{ type: "text", text }] }, ...extra],
}) as unknown as SessionHookInput<"context">
const texts = (event: SessionHookInput<"context">) =>
  event.messages.map((message) => message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""))

async function host(messages: SessionMessages) {
  const fake = createFakeServerContext()
  fake.setMessages(sessionID, messages)
  await setupTodo(fake.context)
  return fake
}

test("a first work request gets the reminder right after it, and it stays there on later steps without repeating", async () => {
  // given
  const fake = await host(stored(user("u1", "Refactor the parser")))
  const first = request("Refactor the parser")
  const later = request("Refactor the parser", [{ role: "assistant", content: [{ type: "text", text: "working" }] }] as never)

  // when
  await fake.fire("context", first)
  fake.setMessages(sessionID, stored(user("u1", "Refactor the parser"), answered))
  await fake.fire("context", later)
  await fake.fire("context", later)

  // then
  expect(texts(first)).toEqual(["Refactor the parser", FIRST_TURN_REMINDER])
  expect(texts(later)).toEqual(["Refactor the parser", FIRST_TURN_REMINDER, "working"])
})

test("a session armed before a server restart still gets the reminder after the restart", async () => {
  // given
  const before = await host(stored(user("u1", "Refactor the parser")))
  await before.fire("context", request("Refactor the parser"))
  const after = createFakeServerContext()
  for (const [key, value] of before.store) after.store.set(key, value)
  after.setMessages(sessionID, stored(user("u1", "Refactor the parser"), answered, user("u2", "Now add tests")))
  await setupTodo(after.context)
  const later = request("Refactor the parser", [{ role: "user", content: [{ type: "text", text: "Now add tests" }] }])

  // when
  await after.fire("context", later)

  // then
  expect(texts(later)).toEqual(["Refactor the parser", FIRST_TURN_REMINDER, "Now add tests"])
})

test("deleting the session removes its stored decision", async () => {
  // given
  const fake = await host(stored(user("u1", "Refactor the parser")))
  await fake.fire("context", request("Refactor the parser"))
  const key = `first-turn:${sessionID}`
  const armed = fake.store.get(key)

  // when
  await fake.deliver({ type: "session.deleted", id: "evt_1", created: 0, data: { sessionID } } as unknown as ServerEvent)

  // then
  expect(armed).toEqual({ request: "Refactor the parser" })
  expect(fake.store.has(key)).toBe(false)
})

test.each([
  ["a question", stored(user("u1", "What does this function do?"))],
  ["an exclamation inside quotes", stored(user("u1", 'Say "hello!"'))],
  ["a session opened by synthetic input", stored(synthetic("y1", "Continue the goal"))],
  ["a session whose first turn already finished", stored(user("u1", "Refactor the parser"), answered)],
  ["a second request", stored(user("u1", "Refactor the parser"), user("u2", "Refactor the parser"))],
])("%s never arms the reminder", async (_, messages) => {
  // given
  const fake = await host(messages)
  const event = request(messages[0]?.type === "user" ? messages[0].text : "Continue the goal")

  // when
  await fake.fire("context", event)

  // then
  expect(texts(event)).not.toContain(FIRST_TURN_REMINDER)
})

test("an unarmed session decides once, and a later request reads neither the history nor writes the storage again", async () => {
  // given
  const fake = createFakeServerContext()
  fake.setMessages(sessionID, stored(user("u1", "What does this function do?")))
  const { session, storage } = fake.context
  const calls: string[] = []
  await setupTodo({
    ...fake.context,
    session: { ...session, context: (input) => (calls.push("context"), session.context(input)) },
    storage: { ...storage, set: (key, value) => (calls.push("set"), storage.set(key, value)) },
  })
  await fake.fire("context", request("What does this function do?"))
  const afterFirst = [...calls]

  // when
  await fake.fire("context", request("What does this function do?"))

  // then
  expect(afterFirst).toEqual(["context", "set"])
  expect(calls).toEqual(["context", "set"])
})

test("no reminder when the todo tool is not available", async () => {
  // given
  const fake = await host(stored(user("u1", "Refactor the parser")))
  const event = { ...request("Refactor the parser"), tools: {} } as SessionHookInput<"context">

  // when
  await fake.fire("context", event)

  // then
  expect(texts(event)).toEqual(["Refactor the parser"])
})
