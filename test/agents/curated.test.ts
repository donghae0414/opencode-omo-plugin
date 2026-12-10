import { describe, expect, test } from "bun:test"
import { curatedPermissions, registerCuratedAgent } from "../../src/agents/curated"
import { createFakeServerContext } from "../helpers/fake-context"

describe("curated agent rules", () => {
  test("put the deny-all first, then one allow per tool, then the extra rules in order", () => {
    // when
    const rules = curatedPermissions(["read", "lsp_symbols"], [
      { action: "read", resource: "*.env", effect: "ask" },
      { action: "external_directory", resource: "*", effect: "allow" },
    ])

    // then
    expect(rules).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      { action: "read", resource: "*", effect: "allow" },
      { action: "lsp_symbols", resource: "*", effect: "allow" },
      { action: "read", resource: "*.env", effect: "ask" },
      { action: "external_directory", resource: "*", effect: "allow" },
    ])
  })

  test("register an agent that may edit, with its fields and rules set by one transform", async () => {
    // given
    const host = createFakeServerContext()

    // when
    await registerCuratedAgent(host.context.agent, {
      id: "writer",
      tools: ["read", "edit"],
      rules: [{ action: "edit", resource: "*.lock", effect: "deny" }],
      configure(item) {
        item.description = "Edits files."
        item.mode = "subagent"
      },
    })

    // then
    const writer = host.agents().get("writer")!
    expect(writer.description).toBe("Edits files.")
    expect(writer.mode).toBe("subagent")
    expect(writer.permissions).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      { action: "read", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "allow" },
      { action: "edit", resource: "*.lock", effect: "deny" },
    ])
  })
})
