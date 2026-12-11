import { describe, expect, test } from "bun:test"
import { curatedPermissions, registerCuratedAgent } from "../../src/agents/curated"
import { createFakeServerContext } from "../helpers/fake-context"
import type { PermissionEvaluation } from "../helpers/fake-context"

const READ_RULES = [
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
  { action: "subagent", resource: "*", effect: "deny" },
  { action: "external_directory", resource: "*", effect: "allow" },
] as const

async function reader() {
  const host = createFakeServerContext()
  await registerCuratedAgent(host.context, {
    id: "reader",
    tools: ["read", "lsp_symbols"],
    configure(item) {
      item.description = "Reads files."
      item.mode = "subagent"
    },
  })
  const evaluate = (agent: string, action: string, effect: PermissionEvaluation["effect"] = "allow") =>
    host.evaluate({ sessionID: "ses_1", agent, action, resources: ["*"], effect } as unknown as PermissionEvaluation)
  return { host, evaluate }
}

describe("curated agent rules", () => {
  test("put the deny-all first, then one allow per tool, then opencode explore's read rules", () => {
    // when
    const rules = curatedPermissions(["read", "lsp_symbols"])

    // then
    expect(rules).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      { action: "read", resource: "*", effect: "allow" },
      { action: "lsp_symbols", resource: "*", effect: "allow" },
      ...READ_RULES,
    ])
  })

  test("leave out the read rules for an agent that is not read-only", () => {
    // when
    const rules = curatedPermissions(["read", "write"], false)

    // then
    expect(rules).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      { action: "read", resource: "*", effect: "allow" },
      { action: "write", resource: "*", effect: "allow" },
    ])
  })

  test("register an agent with its fields and rules set by one transform", async () => {
    // when
    const { host } = await reader()

    // then
    const agent = host.agents().get("reader")!
    expect(agent.description).toBe("Reads files.")
    expect(agent.mode).toBe("subagent")
    expect(agent.permissions).toEqual(curatedPermissions(["read", "lsp_symbols"]))
  })

  test("existingOnly does not create an agent that another plugin removed", async () => {
    // given
    const host = createFakeServerContext()
    await host.context.agent.transform((editor) => editor.remove("explore"))

    // when
    await registerCuratedAgent(host.context, { id: "explore", tools: ["read"], existingOnly: true, configure() {} })

    // then
    expect(host.agents().has("explore")).toBe(false)
  })
})

describe("curated agent permission guard", () => {
  test("denies every action outside the agent's tools even when later rules allowed it", async () => {
    // given
    const { evaluate } = await reader()

    // when
    const results = await Promise.all(["shell", "edit", "write", "execute", "webfetch", "subagent"].map((action) => evaluate("reader", action)))

    // then
    expect(results.map((result) => [result.action, result.effect])).toEqual(
      ["shell", "edit", "write", "execute", "webfetch", "subagent"].map((action) => [action, "deny"]))
    expect(results[0]!.message).toBe("The reader agent is read-only and cannot use shell.")
  })

  test("keeps the rule result for the agent's tools, its read rules, and other agents", async () => {
    // given
    const { evaluate } = await reader()

    // when
    const kept = await Promise.all([
      evaluate("reader", "read", "ask"),
      evaluate("reader", "lsp_symbols"),
      evaluate("reader", "external_directory"),
      evaluate("build", "shell"),
    ])

    // then
    expect(kept.map((result) => [result.agent, result.action, result.effect, result.message])).toEqual([
      ["reader", "read", "ask", undefined],
      ["reader", "lsp_symbols", "allow", undefined],
      ["reader", "external_directory", "allow", undefined],
      ["build", "shell", "allow", undefined],
    ])
  })
})
