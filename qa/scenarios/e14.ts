import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { writeTsFixture } from "./e11.ts"

const MUTATIONS = new Set(["edit", "write", "patch"])

export async function e14(host: QaHost) {
  // given
  await writeTsFixture(host.env.work)
  const session = await host.createSession()
  await host.plugin()

  // when
  const main = join(host.env.work, "src", "main.ts")
  await host.prompt(session, `Make exactly one edit tool call on ${main}: replace the line \`console.log(greet("main"))\` with the two lines \`const count: number = greet("main")\` and \`console.log(count)\`. If you call it from a Code Mode program, return the edit call's result from the program. Do not fix anything afterwards and do not call any other tool; after that single call, reply with the tool result text you received and end your turn.`)

  // then
  const messages = await host.transcript(session, "parent")
  const calls = messages.flatMap(message => message.type === "assistant" ? message.content : [])
    .flatMap(part => part.type === "tool" && part.state.status === "completed" &&
      (MUTATIONS.has(part.name) || part.name === "execute" && /tools\.(edit|write|patch)\b/.test(JSON.stringify(part.state.input)))
      ? [{ name: part.name, input: part.state.input, output: JSON.stringify(part.state.content ?? "") }] : [])
  host.observations.editCalls = calls
  check(calls.length > 0, "the model made no completed edit call")
  check(calls.some(call => call.output.includes("LSP errors detected in") && call.output.includes("(2322)")),
    "no edit result carries the appended TS2322 error")
}
