import { describe, expect, test } from "bun:test"
import { curatedPermissions } from "../../src/agents/curated"
import { REMOTE_RESEARCH } from "../../src/agents/remote-research"
import { currentBoot } from "../../src/goal/store"
import { PLAN_CONSULTANT, PLAN_CONSULTANT_DESCRIPTION, buildPlanConsultantPrompt } from "../../src/plan-agents/plan-consultant"
import { PLAN_REVIEWER, PLAN_REVIEWER_DESCRIPTION, PLAN_REVIEWER_PROMPT } from "../../src/plan-agents/plan-reviewer"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"
import type { PermissionEvaluation } from "../helpers/fake-context"

const ALL_LSP = ["lsp_diagnostics", "lsp_goto_definition", "lsp_find_references", "lsp_symbols"]

async function plugin(pluginOptions?: Record<string, unknown>) {
  const host = createFakeServerContext()
  const setup = await setupPlugin({ ...host.context, ...(pluginOptions ? { options: pluginOptions } : {}) }, {
    boot: currentBoot(), warn: () => {}, clock: host.clock,
  })
  await setup.stopLsp?.()
  return host
}

describe("plan agents", () => {
  test("registers plan-consultant and plan-reviewer as hidden read-only subagents without a model", async () => {
    // when
    const host = await plugin()

    // then
    const tools = curatedPermissions(["grep", "glob", "read", ...ALL_LSP, REMOTE_RESEARCH])
    const consultant = host.agents().get(PLAN_CONSULTANT)!
    const reviewer = host.agents().get(PLAN_REVIEWER)!
    expect([consultant.mode, consultant.hidden, consultant.model]).toEqual(["subagent", true, undefined])
    expect([reviewer.mode, reviewer.hidden, reviewer.model]).toEqual(["subagent", true, undefined])
    expect(consultant.permissions).toEqual(tools)
    expect(reviewer.permissions).toEqual(tools)
    expect([consultant.description, consultant.system]).toEqual([PLAN_CONSULTANT_DESCRIPTION, buildPlanConsultantPrompt(true)])
    expect([reviewer.description, reviewer.system]).toEqual([PLAN_REVIEWER_DESCRIPTION, PLAN_REVIEWER_PROMPT])
  })

  test("stay read-only under a global allow: shell, edits and subagents are denied, their own tools are allowed", async () => {
    // given
    const host = await plugin()
    const evaluate = (agent: string, action: string) =>
      host.evaluate({ sessionID: "ses_1", agent, action, resources: ["*"], effect: "allow" } as unknown as PermissionEvaluation)

    // when
    const results = await Promise.all([PLAN_CONSULTANT, PLAN_REVIEWER].flatMap((agent) =>
      ["shell", "edit", "execute", "subagent", REMOTE_RESEARCH, "glob"].map((action) => evaluate(agent, action))))

    // then
    expect(results.map((result) => [result.agent, result.action, result.effect])).toEqual([PLAN_CONSULTANT, PLAN_REVIEWER].flatMap((agent) => [
      [agent, "shell", "deny"], [agent, "edit", "deny"], [agent, "execute", "deny"], [agent, "subagent", "deny"],
      [agent, REMOTE_RESEARCH, "allow"], [agent, "glob", "allow"],
    ]))
  })

  test("drop remote_research from tools and prompt when it is disabled", async () => {
    // when
    const host = await plugin({ disabled_tools: [REMOTE_RESEARCH] })

    // then
    const consultant = host.agents().get(PLAN_CONSULTANT)!
    expect(consultant.permissions).toEqual(curatedPermissions(["grep", "glob", "read", ...ALL_LSP]))
    expect(consultant.system).toBe(buildPlanConsultantPrompt(false))
    expect(consultant.system).not.toContain(REMOTE_RESEARCH)
    expect(host.agents().get(PLAN_REVIEWER)!.permissions).toEqual(curatedPermissions(["grep", "glob", "read", ...ALL_LSP]))
  })
})
