import { describe, expect, test } from "bun:test"
import { curatedPermissions } from "../../src/agents/curated"
import { REMOTE_RESEARCH } from "../../src/agents/remote-research"
import { currentBoot } from "../../src/goal/store"
import { PLAN_CONSULTANT, PLAN_CONSULTANT_DESCRIPTION, buildPlanConsultantPrompt } from "../../src/plan-agents/plan-consultant"
import { PLAN_REVIEWER, PLAN_REVIEWER_DESCRIPTION, PLAN_REVIEWER_PROMPT } from "../../src/plan-agents/plan-reviewer"
import { PLAN_REVIEWER_ONE_SHOT_LINE, planGatedLine } from "../../src/plan-agents/register"
import type { Rule } from "../../src/agents/curated"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"
import type { PermissionEvaluation, SessionHookInput } from "../helpers/fake-context"

const ALL_LSP = ["lsp_diagnostics", "lsp_goto_definition", "lsp_find_references", "lsp_symbols"]

async function plugin(pluginOptions?: Record<string, unknown>) {
  const host = createFakeServerContext()
  const setup = await setupPlugin({ ...host.context, ...(pluginOptions ? { options: pluginOptions } : {}) }, {
    boot: currentBoot(), warn: () => {}, clock: host.clock,
  })
  await setup.stopLsp?.()
  return host
}

// opencode 2.5.1 core가 `context` 훅에서 붙이는 서브에이전트 목록의 모양이다(E2E E83 receipt의 부모 요청 `subagent` 설명).
const CORE_LIST = "Spawns an agent in a child session to work on the specified task.\n\nAvailable subagents:\n- explore: Contextual grep for codebases.\n- librarian: Remote research."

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

describe("plan-gated lines in the subagent list", () => {
  const context = (tools: Record<string, { description: string; input: object }>) =>
    ({ sessionID: "ses_1", agent: "build", system: [], messages: [], tools } as unknown as SessionHookInput<"context">)
  const subagent = () => context({ subagent: { description: CORE_LIST, input: {} } })

  // opencode는 호출자(build)의 규칙에 전역 규칙과 `agents.build` 규칙을 차례로 붙인다. 여기서는 그 결과를 바로 둔다.
  async function withCaller(rules: readonly Rule[] = [{ action: "*", resource: "*", effect: "allow" }]) {
    const host = await plugin()
    await host.context.agent.transform((editor) => editor.update("build", (agent) => {
      agent.mode = "primary"
      agent.permissions = [...rules]
    }))
    return host
  }

  for (const kind of ["context", "compaction", "generate"] as const) {
    test(`follow opencode's subagent list as omo's two lines in the ${kind} hook`, async () => {
      // given
      const host = await withCaller()
      const event = subagent()

      // when
      await host.fire(kind, event as unknown as SessionHookInput<typeof kind>)

      // then
      expect(event.tools["subagent"]!.description).toBe(
        `${CORE_LIST}\n\n${planGatedLine([PLAN_CONSULTANT, PLAN_REVIEWER])}\n${PLAN_REVIEWER_ONE_SHOT_LINE}`)
      expect(planGatedLine([PLAN_CONSULTANT, PLAN_REVIEWER]).endsWith("): plan-consultant, plan-reviewer")).toBe(true)
    })
  }

  test("name only the plan agents that are still loaded, hidden and allowed for the caller", async () => {
    // given: plan-consultant는 꺼져 있고(opencode가 목록에서 지운다), plan-reviewer는 남아 있다
    const disabled = await withCaller()
    await disabled.context.agent.transform((editor) => editor.remove(PLAN_CONSULTANT))
    // given: plan-reviewer가 일반 목록에 보인다
    const visible = await withCaller()
    await visible.context.agent.transform((editor) => editor.update(PLAN_REVIEWER, (agent) => void (agent.hidden = false)))
    // given: 호출자 규칙이 plan-reviewer 호출을 거부한다(마지막으로 일치한 규칙이 이긴다)
    const denied = await withCaller([
      { action: "*", resource: "*", effect: "allow" }, { action: "subagent", resource: "plan-rev*", effect: "deny" },
    ])
    const events = [subagent(), subagent(), subagent()]

    // when
    await disabled.fire("context", events[0]!)
    await visible.fire("context", events[1]!)
    await denied.fire("context", events[2]!)

    // then
    expect(events.map((event) => event.tools["subagent"]!.description)).toEqual([
      `${CORE_LIST}\n\n${planGatedLine([PLAN_REVIEWER])}\n${PLAN_REVIEWER_ONE_SHOT_LINE}`,
      `${CORE_LIST}\n\n${planGatedLine([PLAN_CONSULTANT])}`,
      `${CORE_LIST}\n\n${planGatedLine([PLAN_CONSULTANT])}`,
    ])
  })

  test("are not added when no plan agent is left for the caller", async () => {
    // given
    const host = await withCaller([{ action: "subagent", resource: "plan-*", effect: "deny" }])
    const event = subagent()

    // when
    await host.fire("context", event)

    // then
    expect(event.tools["subagent"]!.description).toBe(CORE_LIST)
  })

  test("are not added when the request has no subagent tool", async () => {
    // given
    const host = await withCaller()
    const event = context({ read: { description: "Read a file.", input: {} } })

    // when
    await host.fire("context", event)

    // then
    expect(event.tools).toEqual({ read: { description: "Read a file.", input: {} } })
  })
})
