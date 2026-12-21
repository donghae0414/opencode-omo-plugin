import { describe, expect, test } from "bun:test"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { currentBoot } from "../../src/goal/store"
import { registerPlanGate } from "../../src/plan-gate/register"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"
import type { PermissionEvaluation, SessionHookInput, SessionInfo } from "../helpers/fake-context"

type After = ToolHooks["execute.after"]

async function plugin() {
  const host = createFakeServerContext()
  host.setSession("top", { id: "top" } as SessionInfo)
  host.setSession("child", { id: "child", parentID: "top" } as unknown as SessionInfo)
  const setup = await setupPlugin(host.context, { boot: currentBoot(), warn: (error) => { throw error }, clock: host.clock })
  await setup.stopLsp?.()
  return { host, planGate: setup.planGate }
}

type Host = Awaited<ReturnType<typeof plugin>>["host"]

async function prompt(host: Host, sessionID: string, text: string, extra: { skills?: string[]; metadata?: Record<string, unknown> } = {}) {
  await host.fire("prompt", {
    sessionID, messageID: "m", prompt: { text, skills: extra.skills?.map((id) => ({ id })) }, metadata: extra.metadata, delivery: "steer",
  } as unknown as SessionHookInput<"prompt">)
}

async function toolDone(host: Host, sessionID: string, tool: string, input: unknown, status: "completed" | "error" = "completed") {
  await host.fireTool("execute.after", {
    tool, input, sessionID, codemode: false, agent: "build", messageID: "m", id: "c",
    ...(status === "completed" ? { status, result: {} } : { status, error: {} }),
  } as unknown as After)
}

async function spawn(host: Host, sessionID: string, agent: string) {
  const event = await host.evaluate({ sessionID, agent: "build", action: "subagent", resources: [agent], effect: "allow" } as unknown as PermissionEvaluation)
  return { effect: event.effect, message: event.message }
}

describe("plan gate on subagent spawns", () => {
  test("denies plan-reviewer in a fresh session and leaves other agents and actions alone", async () => {
    const { host } = await plugin()
    const denied = await spawn(host, "top", "plan-reviewer")
    expect(denied.effect).toBe("deny")
    expect(denied.message).toContain(`Agent "plan-reviewer" is plan-gated: it is available only after the user explicitly requests the ulw-plan workflow`)
    expect(await spawn(host, "top", "explore")).toEqual({ effect: "allow", message: undefined })
    const read = await host.evaluate({ sessionID: "top", action: "read", resources: ["plan-reviewer"], effect: "allow" } as unknown as PermissionEvaluation)
    expect(read.effect).toBe("allow")
  })

  test("allows plan-consultant after a user ulw-plan request and a plan file write, until ulw-execute loads", async () => {
    const { host, planGate } = await plugin()
    await prompt(host, "top", "ulw-plan: add the export command")
    expect((await spawn(host, "top", "plan-consultant")).message).toContain("no plan artifact (.opencode-omo/plans/*.md) was touched")
    await toolDone(host, "top", "write", { path: "/repo/.opencode-omo/plans/export.md", content: "# plan" })
    expect(await spawn(host, "top", "plan-consultant")).toEqual({ effect: "allow", message: undefined })
    expect((await planGate.stateFor("top")).planArtifactReferences()).toEqual([{ path: "/repo/.opencode-omo/plans/export.md", count: 1, lastTouchedAt: 1 }])
    await toolDone(host, "top", "skill", { id: "ulw-execute" })
    expect((await spawn(host, "top", "plan-consultant")).message).toContain("the ulw-execute skill was already invoked in this session")
  })

  test("a user-attached ulw-plan skill opens the request half of the gate", async () => {
    const { host } = await plugin()
    await prompt(host, "top", "go", { skills: ["ulw-plan"] })
    await toolDone(host, "top", "read", { path: ".opencode-omo/plans/a.md" })
    expect((await spawn(host, "top", "plan-reviewer")).effect).toBe("allow")
  })

  test("child-session, automation and goal prompts do not open the gate", async () => {
    const { host } = await plugin()
    await prompt(host, "child", "ulw-plan please")
    await prompt(host, "top", "ulw-plan please", { metadata: { automation: { id: "auto_1" } } })
    await prompt(host, "top", "ulw-plan please", { metadata: { source: "goal" } })
    await toolDone(host, "top", "write", { path: ".opencode-omo/plans/a.md" })
    await toolDone(host, "child", "write", { path: ".opencode-omo/plans/a.md" })
    expect((await spawn(host, "top", "plan-reviewer")).message).toContain("no such request was made")
    expect((await spawn(host, "child", "plan-reviewer")).message).toContain("no such request was made")
  })

  test("a failed plan write does not count as a plan artifact", async () => {
    const { host } = await plugin()
    await prompt(host, "top", "ulw-plan: add the export command")
    await toolDone(host, "top", "write", { path: ".opencode-omo/plans/a.md" }, "error")
    expect((await spawn(host, "top", "plan-reviewer")).message).toContain("no plan artifact")
  })

  test("a deleted session loses its gate state", async () => {
    const { host, planGate } = await plugin()
    await prompt(host, "top", "ulw-plan")
    await toolDone(host, "top", "write", { path: ".opencode-omo/plans/a.md" })
    expect(host.store.has("plan-gate:top")).toBe(true)
    await host.deliver({ type: "session.deleted", data: { sessionID: "top" } } as never)
    expect(host.store.has("plan-gate:top")).toBe(false)
    expect((await planGate.stateFor("top")).hasUserRequested("ulw-plan")).toBe(false)
    expect((await planGate.stateFor("top")).hasPlanArtifact()).toBe(false)
  })
})

describe("plan gate key cleanup", () => {
  const deleted = (sessionID: string) => ({ type: "session.deleted", data: { sessionID } }) as never

  test("a failed key removal does not stop the removal for the next deleted session", async () => {
    const host = createFakeServerContext()
    const warnings: unknown[] = []
    const planGate = await registerPlanGate(host.context, (error) => void warnings.push(error))
    await planGate.swept
    host.store.set("plan-gate:a", { requested: ["ulw-plan"] })
    host.store.set("plan-gate:b", { requested: ["ulw-plan"] })
    host.failNext("storage.remove")
    await host.deliver(deleted("a"))
    await host.deliver(deleted("b"))
    expect(host.store.has("plan-gate:a")).toBe(true)
    expect(host.store.has("plan-gate:b")).toBe(false)
    expect(warnings).toEqual([new Error("injected failure: storage.remove")])
  })

  test("startup removes the keys of sessions deleted while the server was down and keeps the rest", async () => {
    const host = createFakeServerContext()
    host.setSession("flaky", { id: "flaky" } as SessionInfo)
    host.setSession("live", { id: "live" } as SessionInfo)
    for (const id of ["flaky", "gone", "live"]) host.store.set(`plan-gate:${id}`, { requested: ["ulw-plan"] })
    host.store.set("goal:gone", {})
    for (const id of ["gone", "live"]) host.store.set(`plan-review:${id}`, "Review the work plan at /repo/.opencode-omo/plans/a.md for contradictions and blocking issues.")
    // 키는 이름 순서로 본다. 그래서 첫 `session.get`은 flaky의 것이다.
    host.failNext("session.get", new Error("database busy"))
    const warnings: unknown[] = []
    const planGate = await registerPlanGate(host.context, (error) => void warnings.push(error))
    await planGate.swept
    expect([...host.store.keys()].sort()).toEqual(["goal:gone", "plan-gate:flaky", "plan-gate:live", "plan-review:live"])
    expect(warnings).toEqual([new Error("database busy")])
  })

  test("startup cleanup reads every page of keys", async () => {
    const host = createFakeServerContext()
    host.setSession("live", { id: "live" } as SessionInfo)
    // `storage.scan`은 한 페이지에 100개씩 준다. 그래서 지운 세션 150개의 키는 두 페이지에 걸친다.
    const gone = Array.from({ length: 150 }, (_, index) => `gone${String(index).padStart(3, "0")}`)
    for (const id of [...gone, "live"]) {
      host.store.set(`plan-gate:${id}`, { requested: ["ulw-plan"] })
      host.store.set(`plan-review:${id}`, "Review the work plan at /repo/.opencode-omo/plans/a.md for contradictions and blocking issues.")
    }
    const planGate = await registerPlanGate(host.context, (error) => { throw error })
    await planGate.swept
    expect([...host.store.keys()].sort()).toEqual(["plan-gate:live", "plan-review:live"])
  })

  test("a failed plan-gate key sweep does not stop the plan-review key sweep", async () => {
    const host = createFakeServerContext()
    host.store.set("plan-gate:gone", { requested: ["ulw-plan"] })
    host.store.set("plan-review:gone", "Review the work plan at /repo/.opencode-omo/plans/a.md for contradictions and blocking issues.")
    // 첫 `storage.scan`은 `plan-gate:` 키의 정리가 부른다.
    host.failNext("storage.scan")
    const warnings: unknown[] = []
    const planGate = await registerPlanGate(host.context, (error) => void warnings.push(error))
    await planGate.swept
    expect([...host.store.keys()]).toEqual(["plan-gate:gone"])
    expect(warnings).toEqual([new Error("injected failure: storage.scan")])
  })
})
