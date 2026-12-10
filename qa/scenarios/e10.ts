import { check, expectPhases, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

export async function e10(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  const ask = "Track this work with the native todo tool: init one phase Plan with the tasks alpha and beta. Do nothing else and do not change the todos again."
  await host.prompt(session, ask)
  const turn = await host.transcript(session, "turn")
  const init = tools(turn, "todo").find(call => call.state.status === "completed" && call.state.input.op === "init")
  const result = init?.state.status === "completed" ? init.state.content.map(part => part.type === "text" ? part.text : "").join("") : ""
  check(result.startsWith(`Ask: ${ask}\nNow: alpha (Plan)\nNext: beta (Plan)\n\n`), "the todo result did not open with the captured Ask, Now and Next")

  // when: the user edits the list through the public session command route.
  await host.command(session, "done alph", "todo")
  const edited = await host.todo(session, "after /todo done")
  await host.prompt(session, "Reply with the single word ok.")

  // then
  expectPhases(edited.phases, [
    { name: "Plan", tasks: [{ content: "alpha", status: "completed" }, { content: "beta", status: "in_progress" }] },
  ])
  const after = await host.transcript(session, "after next turn")
  check(after.some(message => message.type === "synthetic" &&
    message.text.includes("The user manually modified the todo list (/todo done alpha).")),
  "the /todo edit did not reach the model on the next turn")
}
