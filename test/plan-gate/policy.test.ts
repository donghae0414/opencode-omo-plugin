import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { SPAWN_LINE } from "../../src/category/register"
import { registerPlanGate } from "../../src/plan-gate/register"
import { PLAN_REVIEWER_SEND_DENIAL, buildPlanReviewPrompt } from "../../src/plan-gate/review-contract"
import { createFakeServerContext } from "../helpers/fake-context"
import type { SessionHookInput, SessionInfo, SessionMessages } from "../helpers/fake-context"

type Before = ToolHooks["execute.before"]

let root: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plan-policy-")))
  mkdirSync(join(root, ".omo", "plans"), { recursive: true })
  writeFileSync(join(root, ".omo", "plans", "a.md"), "# a")
  writeFileSync(join(root, ".omo", "plans", "b.md"), "# b")
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

async function setup() {
  const host = createFakeServerContext({ directory: root })
  host.setSession("top", { id: "top" } as SessionInfo)
  host.setSession("reviewer", { id: "reviewer", parentID: "top", agent: "plan-reviewer" } as unknown as SessionInfo)
  host.setSession("explorer", { id: "explorer", parentID: "top", agent: "explore" } as unknown as SessionInfo)
  const planGate = await registerPlanGate(host.context, (error) => { throw error })
  await planGate.swept
  return host
}

type Host = Awaited<ReturnType<typeof setup>>

async function openGate(host: Host, touches: readonly string[] = [".omo/plans/a.md"]) {
  await host.fire("prompt", { sessionID: "top", messageID: "m", prompt: { text: "ulw-plan: plan the export" }, delivery: "steer" } as unknown as SessionHookInput<"prompt">)
  for (const path of touches) {
    await host.fireTool("execute.after", {
      tool: "write", input: { path }, sessionID: "top", codemode: false, agent: "build", messageID: "m", id: "c", status: "completed", result: {},
    } as unknown as ToolHooks["execute.after"])
  }
}

async function call(host: Host, input: Record<string, unknown>) {
  const event = { tool: "subagent", input, sessionID: "top", codemode: false, agent: "build", messageID: "m", id: "c" } as unknown as Before
  await host.fireTool("execute.before", event)
  return event.input as Record<string, unknown>
}

async function childPrompt(host: Host, sessionID: string, text: string) {
  const event = { sessionID, messageID: "m", prompt: { text }, delivery: "steer" } as unknown as SessionHookInput<"prompt">
  await host.fire("prompt", event)
  return event.prompt.text
}

describe("plan-reviewer spawn: gate first, then the prompt contract", () => {
  test("the gate refusal comes before the contract refusal", async () => {
    const host = await setup()
    const spawn = call(host, { agent: "plan-reviewer", description: "r", prompt: "Review .omo/plans/a.md and .omo/plans/b.md" })
    await expect(spawn).rejects.toThrow("is plan-gated: it is available only after the user explicitly requests the ulw-plan workflow")
  })

  test("a chatty prompt without a path is replaced by the contract for the most-touched plan", async () => {
    const host = await setup()
    await openGate(host, [".omo/plans/b.md", ".omo/plans/a.md", ".omo/plans/a.md"])
    const input = await call(host, { agent: "plan-reviewer", description: "r", prompt: "Please be thorough and also check the tests." })
    expect(input).toEqual({ agent: "plan-reviewer", description: "r", prompt: buildPlanReviewPrompt(".omo/plans/a.md") })
  })

  test("one explicit existing plan in the project wins over the most-touched plan, with its real path", async () => {
    const host = await setup()
    await openGate(host)
    const input = await call(host, { agent: "plan-reviewer", description: "r", prompt: "Look hard at .omo/plans/b.md please" })
    expect(input.prompt).toBe(buildPlanReviewPrompt(join(root, ".omo", "plans", "b.md")))
  })

  test("two paths, a missing plan, a traversal and a symlink escape are refused", async () => {
    const host = await setup()
    await openGate(host)
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "plan-outside-")))
    try {
      writeFileSync(join(outside, "x.md"), "# x")
      symlinkSync(join(outside, "x.md"), join(root, ".omo", "plans", "link.md"))
      const refused = (prompt: string) => call(host, { agent: "plan-reviewer", description: "r", prompt })
      await expect(refused(".omo/plans/a.md .omo/plans/b.md")).rejects.toThrow("plan-reviewer reviews exactly one plan, but the prompt names 2")
      await expect(refused(".omo/plans/missing.md")).rejects.toThrow("plan-reviewer cannot review .omo/plans/missing.md")
      await expect(refused("../other/.omo/plans/a.md")).rejects.toThrow("plan-reviewer cannot review ../other/.omo/plans/a.md")
      await expect(refused(".omo/plans/link.md")).rejects.toThrow("plan-reviewer cannot review .omo/plans/link.md")
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })

  test("other agents keep the caller prompt", async () => {
    const host = await setup()
    const input = { agent: "explore", description: "e", prompt: "Read .omo/plans/a.md and .omo/plans/b.md" }
    expect(await call(host, { ...input })).toEqual(input)
  })
})

describe("plan-reviewer is one-shot", () => {
  test("a follow-up to a plan-reviewer child is refused, and so is switching another child to plan-reviewer", async () => {
    const host = await setup()
    await expect(call(host, { agent: "plan-reviewer", description: "r", prompt: "again", sessionID: "reviewer" })).rejects.toThrow(PLAN_REVIEWER_SEND_DENIAL)
    await expect(call(host, { agent: "explore", description: "r", prompt: "again", sessionID: "reviewer" })).rejects.toThrow(PLAN_REVIEWER_SEND_DENIAL)
    await expect(call(host, { agent: "plan-reviewer", description: "r", prompt: "go", sessionID: "explorer" })).rejects.toThrow(PLAN_REVIEWER_SEND_DENIAL)
  })

  test("a follow-up to another child and an unknown sessionID pass through", async () => {
    const host = await setup()
    const followUp = { agent: "explore", description: "e", prompt: "more", sessionID: "explorer" }
    expect(await call(host, { ...followUp })).toEqual(followUp)
    const unknown = { agent: "explore", description: "e", prompt: "more", sessionID: "gone" }
    expect(await call(host, { ...unknown })).toEqual(unknown)
  })
})

describe("plan-reviewer child first prompt", () => {
  test("the subagent spawn line is dropped so the child gets only the canonical sentence", async () => {
    const host = await setup()
    await openGate(host)
    const sentence = buildPlanReviewPrompt(".omo/plans/a.md")
    expect(await childPrompt(host, "reviewer", `${SPAWN_LINE}\n${sentence}`)).toBe(sentence)
  })

  test("a Code Mode first prompt gets the contract, and a refused contract becomes the refusal text", async () => {
    const host = await setup()
    const frame = (task: string) => `You are a subagent started by a Code Mode script. The script reads your response as data.\n\nTask:\n${task}`
    expect(await childPrompt(host, "reviewer", frame("review my plan"))).toContain("plan-reviewer requires exactly one .omo/plans/*.md path")
    await openGate(host)
    expect(await childPrompt(host, "reviewer", frame("Review it, and tell me a joke too."))).toBe(buildPlanReviewPrompt(".omo/plans/a.md"))
  })

  test("later prompts and other agents' children are left alone", async () => {
    const host = await setup()
    await openGate(host)
    const text = `${SPAWN_LINE}\nhello`
    expect(await childPrompt(host, "explorer", text)).toBe(text)
    host.setMessages("reviewer", [{ type: "user", text: "earlier" }] as unknown as SessionMessages)
    expect(await childPrompt(host, "reviewer", text)).toBe(text)
  })
})
