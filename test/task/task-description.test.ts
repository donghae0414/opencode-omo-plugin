import { describe, expect, test } from "bun:test"
import type { Rule } from "../../src/agents/curated"
import { CATEGORIES } from "../../src/category/definitions"
import { currentBoot } from "../../src/goal/store"
import { PLAN_CONSULTANT } from "../../src/plan-agents/plan-consultant"
import { PLAN_REVIEWER } from "../../src/plan-agents/plan-reviewer"
import { setupPlugin } from "../../src/server"
import { PLAN_REVIEWER_ONE_SHOT_LINE, TASK_TOOL_DESCRIPTION, planGatedLine } from "../../src/task/description"
import { registerTaskTool } from "../../src/task/register"
import { createFakeServerContext } from "../helpers/fake-context"
import type { SessionHookInput } from "../helpers/fake-context"

const AGENT_LINE = "- subagent_type invokes a loaded agent directly. Available agents: "
const CATEGORY_LINE = "- category routes to the category worker. Available categories:"

// 플러그인이 등록하는 에이전트(explore, librarian, gate-reviewer, plan 에이전트, category) 위에 `task` 도구를 등록한다.
// opencode는 호출자(build)의 규칙에 전역 규칙과 `agents.build` 규칙을 차례로 붙인다. 여기서는 그 결과를 바로 둔다.
async function plugin(options: Record<string, unknown> = {}, rules: readonly Rule[] = [{ action: "*", resource: "*", effect: "allow" }]) {
  const host = createFakeServerContext()
  const setup = await setupPlugin({ ...host.context, options }, { boot: currentBoot(), warn: () => {}, clock: host.clock })
  await setup.stopLsp?.()
  await host.context.agent.transform((editor) => editor.update("build", (agent) => {
    agent.mode = "primary"
    agent.permissions = [...rules]
  }))
  await registerTaskTool(host.context, {
    manager: {} as never, loadSkills: async () => ({ resolved: [], missing: [], blocks: [] }) as never,
    categories: setup.settings.categories, warn: (error) => { throw error },
  })
  return host
}

const request = (tools: Record<string, { description: string; input: object }>) =>
  ({ sessionID: "ses_1", agent: "build", system: [], messages: [], tools } as unknown as SessionHookInput<"context">)
const withTask = () => request({ task: { description: TASK_TOOL_DESCRIPTION, input: {} } })

async function described(host: Awaited<ReturnType<typeof plugin>>, kind: "context" | "compaction" | "generate" = "context") {
  const event = withTask()
  await host.fire(kind, event as unknown as SessionHookInput<typeof kind>)
  return event.tools["task"]!.description
}

function agentLines(description: string) {
  return description.slice(description.indexOf(AGENT_LINE), description.indexOf(CATEGORY_LINE)).trimEnd().split("\n")
}

describe("task tool description", () => {
  for (const kind of ["context", "compaction", "generate"] as const) {
    test(`ends with omo's agent line, the two plan lines and the category list in the ${kind} hook`, async () => {
      // given
      const host = await plugin()

      // when
      const description = await described(host, kind)

      // then
      expect(description.startsWith(`${TASK_TOOL_DESCRIPTION}\n\n${AGENT_LINE}`)).toBe(true)
      expect(agentLines(description)).toEqual([
        `${AGENT_LINE}explore, gate-reviewer, librarian`,
        planGatedLine([PLAN_CONSULTANT, PLAN_REVIEWER]),
        PLAN_REVIEWER_ONE_SHOT_LINE,
      ])
      const categories = description.slice(description.indexOf(CATEGORY_LINE) + CATEGORY_LINE.length + 1)
      expect(categories.split("\n").filter((line) => line.startsWith("  - ")).map((line) => line.slice(4, line.indexOf(":"))))
        .toEqual(CATEGORIES.map((category) => category.name).toSorted())
    })
  }

  test("lists categories as omo does: disabled ones dropped, the configured description first, caller guidance on the next line", async () => {
    // given
    const host = await plugin({ categories: { writing: { disable: true }, quick: { description: "Tiny edits." } } })

    // when
    const description = await described(host)

    // then
    const quick = CATEGORIES.find((category) => category.name === "quick")!
    expect(description).toContain(`\n  - quick: Tiny edits.\n    ${quick.callerGuidance!.replaceAll("\n", "\n    ")}\n`)
    expect(description).not.toContain("  - writing:")
    expect(description).not.toContain("deep-low")
  })

  test("names only the plan agents that are still loaded and allowed for the caller, and never in the general list", async () => {
    // given: plan-consultant는 꺼져 있다(opencode가 목록에서 지운다)
    const disabled = await plugin()
    await disabled.context.agent.transform((editor) => editor.remove(PLAN_CONSULTANT))
    // given: plan-reviewer가 숨김이 아니어도 omo처럼 plan 줄에만 있다
    const visible = await plugin()
    await visible.context.agent.transform((editor) => editor.update(PLAN_REVIEWER, (agent) => void (agent.hidden = false)))
    // given: 호출자 규칙이 plan-reviewer와 librarian 호출을 거부한다(마지막으로 일치한 규칙이 이긴다)
    const denied = await plugin({}, [
      { action: "*", resource: "*", effect: "allow" }, { action: "subagent", resource: "plan-rev*", effect: "deny" },
      { action: "subagent", resource: "librarian", effect: "deny" },
    ])

    // when
    const lines = await Promise.all([disabled, visible, denied].map(async (host) => agentLines(await described(host))))

    // then
    expect(lines).toEqual([
      [`${AGENT_LINE}explore, gate-reviewer, librarian`, planGatedLine([PLAN_REVIEWER]), PLAN_REVIEWER_ONE_SHOT_LINE],
      [`${AGENT_LINE}explore, gate-reviewer, librarian`, planGatedLine([PLAN_CONSULTANT, PLAN_REVIEWER]), PLAN_REVIEWER_ONE_SHOT_LINE],
      [`${AGENT_LINE}explore, gate-reviewer`, planGatedLine([PLAN_CONSULTANT])],
    ])
  })

  test("drops both plan lines when no plan agent is left for the caller", async () => {
    // given
    const host = await plugin({}, [{ action: "*", resource: "*", effect: "allow" }, { action: "subagent", resource: "plan-*", effect: "deny" }])

    // when
    const description = await described(host)

    // then
    expect(agentLines(description)).toEqual([`${AGENT_LINE}explore, gate-reviewer, librarian`])
  })

  test("leaves requests without the task tool alone", async () => {
    // given
    const host = await plugin()
    const event = request({ read: { description: "Read a file.", input: {} } })

    // when
    await host.fire("context", event)

    // then
    expect(event.tools).toEqual({ read: { description: "Read a file.", input: {} } })
  })
})
