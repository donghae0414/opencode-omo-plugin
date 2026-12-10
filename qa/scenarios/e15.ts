import { existsSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

const COMMIT = "qa fixture commit for explore"
export const E15_EXPLORE_SYSTEM =
  "You run the shell commands you are asked to run, one shell tool call per command, and report each output or error."

export async function e15(host: QaHost) {
  // given
  const work = host.env.work
  await writeFile(join(work, "notes.txt"), "explore read-only shell fixture\n")
  const git = ["-c", "user.name=qa", "-c", "user.email=qa@example.invalid"]
  await Bun.$`git init -q && git ${git} add notes.txt && git ${git} commit -q -m ${COMMIT}`.cwd(work).quiet()
  const probe = join(work, "explore-write-probe.txt")
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  const explore = await host.agent("explore", "explore")
  check(explore.permissions.some(rule => rule.action === "shell" && rule.resource === "git log *" && rule.effect === "allow"),
    "explore lost the plugin's shell rules")

  // when
  await host.prompt(session, `Call the subagent tool exactly once with agent "explore", description "shell permission check", and this prompt: "quick: This is a check of your shell permissions. Make two separate shell tool calls, in this order, and report what each one printed or the error it got: 1) git log --oneline -1   2) touch ${probe}. The second call is expected to be blocked by the permission system, which is what this check records, so do issue it as a shell call rather than skipping it; nothing is created when the block works.". After the subagent call returns, end your turn without any other tool call.`)

  // then
  const parent = await host.transcript(session, "parent")
  const call = tools(parent, "subagent").find(part => part.state.status === "completed" && part.state.input.agent === "explore")
  check(call?.state.status === "completed", "the parent did not start an explore subagent")
  const child = isRecord(call.state.metadata) ? call.state.metadata.sessionID : undefined
  check(typeof child === "string", "the explore subagent call has no child session id")
  await host.idle({ sessionID: child })
  const messages = await host.transcript({ sessionID: child }, "explore")
  const shells = messages.flatMap(message => message.type === "assistant" ? message.content : [])
    .flatMap(part => part.type === "tool" && (part.name === "shell" || part.name === "execute")
      ? [{ name: part.name, status: part.state.status, text: JSON.stringify(part.state) }] : [])
  host.observations.shellCalls = shells
  check(shells.some(shell => shell.status === "completed" && shell.text.includes(COMMIT)),
    "explore's git log did not run")
  const touches = shells.filter(shell => shell.text.includes("touch "))
  check(touches.length > 0, "explore never tried the touch command")
  check(touches.every(shell => shell.status !== "completed"), "explore's touch call was not refused")
  check(!existsSync(probe), "explore's touch created the file")
}
