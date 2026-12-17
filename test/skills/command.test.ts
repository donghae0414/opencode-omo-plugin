import { expect, test } from "bun:test"
import { registerSkillCommands } from "../../src/skills/command.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import type { SessionInfo } from "../helpers/fake-context.ts"

const id = "s" as SessionInfo["id"]

test("/ulw-plan sends the arguments as a prompt with the ulw-plan skill attached once", async () => {
  // given
  const host = createFakeServerContext()
  await registerSkillCommands(host.context.command, host.context.session)
  const command = host.commands().find(({ name }) => name === "ulw-plan")
  if (!command) throw new Error("/ulw-plan is not registered")

  // when
  await command.execute({
    sessionID: id,
    prompt: { text: "add a rate limit to /login", skills: [{ id: "ast-grep" }, { id: "ulw-plan" }] },
    delivery: "queue",
  } as unknown as Parameters<typeof command.execute>[0])

  // then
  expect(host.prompts).toEqual([{
    sessionID: id,
    text: "add a rate limit to /login",
    skills: [{ id: "ast-grep" }, { id: "ulw-plan" }],
    delivery: "queue",
  }] as unknown as typeof host.prompts)
})
