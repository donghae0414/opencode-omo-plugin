import { expect, test } from "bun:test"
import { registerSkillCommands } from "../../src/skills/command.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import type { SessionInfo } from "../helpers/fake-context.ts"

const id = "s" as SessionInfo["id"]

async function runUlwPlan(skills: ReadonlyArray<{ readonly id: string }> | undefined) {
  const host = createFakeServerContext()
  await registerSkillCommands(host.context.command, host.context.session, { disabled: new Set() })
  const command = host.commands().find(({ name }) => name === "ulw-plan")
  if (!command) throw new Error("/ulw-plan is not registered")
  await command.execute({
    sessionID: id,
    prompt: { text: "add a rate limit to /login", ...(skills ? { skills } : {}) },
    delivery: "queue",
  } as unknown as Parameters<typeof command.execute>[0])
  return host.prompts
}

test("a skill hidden by disabled_skills or outside enabled_skills has no command", async () => {
  const names = async (filter: Parameters<typeof registerSkillCommands>[2]) => {
    const host = createFakeServerContext()
    await registerSkillCommands(host.context.command, host.context.session, filter)
    return host.commands().map(({ name }) => name)
  }
  expect(await names({ disabled: new Set(["ulw-plan"]) })).toEqual(["ulw-execute"])
  expect(await names({ disabled: new Set(), allowed: new Set(["ulw-plan"]) })).toEqual(["ulw-plan"])
  expect(await names({ disabled: new Set(), allowed: new Set() })).toEqual([])
})

test("/ulw-plan attaches the ulw-plan skill when the prompt has no skills", async () => {
  // given / when
  const prompts = await runUlwPlan(undefined)

  // then
  expect(prompts).toEqual([{
    sessionID: id,
    text: "add a rate limit to /login",
    skills: [{ id: "ulw-plan" }],
    delivery: "queue",
  }] as unknown as typeof prompts)
})

test("/ulw-plan appends the ulw-plan skill after the other attached skills", async () => {
  // given / when
  const prompts = await runUlwPlan([{ id: "ast-grep" }])

  // then
  expect(prompts).toEqual([{
    sessionID: id,
    text: "add a rate limit to /login",
    skills: [{ id: "ast-grep" }, { id: "ulw-plan" }],
    delivery: "queue",
  }] as unknown as typeof prompts)
})

test("/ulw-plan attaches the ulw-plan skill once when the prompt already has it", async () => {
  // given / when
  const prompts = await runUlwPlan([{ id: "ast-grep" }, { id: "ulw-plan" }])

  // then
  expect(prompts).toEqual([{
    sessionID: id,
    text: "add a rate limit to /login",
    skills: [{ id: "ast-grep" }, { id: "ulw-plan" }],
    delivery: "queue",
  }] as unknown as typeof prompts)
})
