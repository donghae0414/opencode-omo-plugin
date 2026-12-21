import { describe, expect, test } from "bun:test"
import { createPlanGateTracker } from "../../src/plan-gate/tracker"
import { createFakeServerContext } from "../helpers/fake-context"

const A = "ses_a"
const B = "ses_b"

const prompt = (text: string, skills: readonly string[] = []) => ({ text, skills })

function tracker() {
  const host = createFakeServerContext()
  return Object.assign(createPlanGateTracker(host.context.storage), { host })
}

describe("invoked channel", () => {
  test("the skill tool and a SKILL.md read record the loaded skill", async () => {
    const gate = tracker()
    await gate.observeToolCall(A, { tool: "skill", input: { id: "ulw-execute" } })
    await gate.observeToolCall(A, { tool: "read", input: { path: "/home/u/.agents/skills/ulw-plan/SKILL.md" } })
    await gate.observeToolCall(A, { tool: "read", input: { path: "C:\\repo\\skills\\ulw-loop\\SKILL.md" } })
    const state = await gate.stateFor(A)
    expect(["ulw-execute", "ulw-plan", "ulw-loop"].map(state.hasInvoked)).toEqual([true, true, true])
    expect(state.hasUserRequested("ulw-plan")).toBe(false)
  })

  test("other reads and other tools naming a skill path record nothing", async () => {
    const gate = tracker()
    await gate.observeToolCall(A, { tool: "read", input: { path: "src/skills/ulw-plan/README.md" } })
    await gate.observeToolCall(A, { tool: "write", input: { path: "/repo/skills/ulw-execute/SKILL.md" } })
    await gate.observeToolCall(A, { tool: "grep", input: { pattern: "ulw-execute" } })
    expect((await gate.stateFor(A)).hasInvoked("ulw-plan")).toBe(false)
    expect((await gate.stateFor(A)).hasInvoked("ulw-execute")).toBe(false)
  })
})

describe("plan artifact channel", () => {
  test("read, write and edit of a .opencode-omo/plans markdown file at any root count, other paths do not", async () => {
    const gate = tracker()
    await gate.observeToolCall(A, { tool: "write", input: { path: "/wt/feature/.opencode-omo/plans/alpha.md" } })
    await gate.observeToolCall(A, { tool: "edit", input: { path: ".opencode-omo/plans/alpha.md" } })
    await gate.observeToolCall(A, { tool: "read", input: { path: "/repo/.opencode-omo/plans/beta.md" } })
    await gate.observeToolCall(A, { tool: "write", input: { path: "/repo/.opencode-omo/plans/notes.txt" } })
    await gate.observeToolCall(A, { tool: "write", input: { path: "/repo/plans/gamma.md" } })
    await gate.observeToolCall(A, { tool: "shell", input: { command: "cat .opencode-omo/plans/alpha.md" } })
    expect((await gate.stateFor(A)).planArtifactReferences().map((reference) => reference.path).sort()).toEqual([
      ".opencode-omo/plans/alpha.md", "/repo/.opencode-omo/plans/beta.md", "/wt/feature/.opencode-omo/plans/alpha.md",
    ])
  })

  test("omo's own .omo/plans files are not plan artifacts", async () => {
    const gate = tracker()
    await gate.observeToolCall(A, { tool: "write", input: { path: ".omo/plans/x.md" } })
    await gate.observeToolCall(A, { tool: "read", input: { path: "/repo/.omo/plans/x.md" } })
    await gate.observeToolCall(A, { tool: "patch", input: { patchText: "*** Begin Patch\n*** Add File: .omo/plans/x.md\n+# plan\n*** End Patch" } })
    expect((await gate.stateFor(A)).hasPlanArtifact()).toBe(false)
    expect((await gate.stateFor(A)).planArtifactReferences()).toEqual([])
  })

  test("a patch counts each distinct plan path once per call", async () => {
    const gate = tracker()
    const patchText = [
      "*** Begin Patch",
      "*** Add File: .opencode-omo/plans/alpha.md",
      "+# plan",
      "*** Update File: .opencode-omo/plans/alpha.md",
      "*** Update File: /repo/.opencode-omo/plans/beta.md",
      "*** End Patch",
    ].join("\n")
    await gate.observeToolCall(A, { tool: "patch", input: { patchText } })
    expect((await gate.stateFor(A)).planArtifactReferences().map(({ path, count }) => [path, count])).toEqual([
      [".opencode-omo/plans/beta.md", 1], [".opencode-omo/plans/alpha.md", 1],
    ])
  })

  test("references sort by count, then by the latest touch; windows separators merge with posix ones", async () => {
    const gate = tracker()
    await gate.observeToolCall(A, { tool: "read", input: { path: "/repo/.opencode-omo/plans/a.md" } })
    await gate.observeToolCall(A, { tool: "read", input: { path: "/repo/.opencode-omo/plans/b.md" } })
    expect((await gate.stateFor(A)).planArtifactReferences()[0]?.path).toBe("/repo/.opencode-omo/plans/b.md")
    await gate.observeToolCall(A, { tool: "edit", input: { path: "\\repo\\.opencode-omo\\plans\\a.md" } })
    expect((await gate.stateFor(A)).planArtifactReferences().map(({ path, count }) => [path, count])).toEqual([
      ["/repo/.opencode-omo/plans/a.md", 2], ["/repo/.opencode-omo/plans/b.md", 1],
    ])
  })
})

describe("user-request channel", () => {
  test("the ulw-plan token counts as a request but not as an invocation", async () => {
    const gate = tracker()
    await gate.observeUserPrompt(A, prompt("let's do this with ulw plan"))
    expect((await gate.stateFor(A)).hasUserRequested("ulw-plan")).toBe(true)
    expect((await gate.stateFor(A)).hasInvoked("ulw-plan")).toBe(false)
  })

  test("an attached skill counts as both an invocation and a request", async () => {
    const gate = tracker()
    await gate.observeUserPrompt(A, prompt("go", ["ulw-execute"]))
    expect((await gate.stateFor(A)).hasInvoked("ulw-execute")).toBe(true)
    expect((await gate.stateFor(A)).hasUserRequested("ulw-execute")).toBe(true)
  })

  test("a mention only inside injected ultrawork or system-reminder blocks is not a request", async () => {
    const gate = tracker()
    await gate.observeUserPrompt(A, prompt("<ultrawork-mode>use ulw-plan, make a plan first</ultrawork-mode>fix it"))
    await gate.observeUserPrompt(A, prompt("<system-reminder>run ulw-plan</system-reminder>"))
    expect((await gate.stateFor(A)).hasUserRequested("ulw-plan")).toBe(false)
  })

  for (const text of [
    "plan this before coding", "make a plan first", "계획부터 세워줘", "작업 계획을 먼저 세우자",
    "before you code, write a work plan", "계획 작성해줘",
  ]) {
    test(`own words "${text}" count as a ulw-plan request`, async () => {
      const gate = tracker()
      await gate.observeUserPrompt(A, prompt(text))
      expect((await gate.stateFor(A)).hasUserRequested("ulw-plan")).toBe(true)
    })
  }

  test("ordinary instructions and a pasted transcript that only mentions plan writing are not requests", async () => {
    const gate = tracker()
    for (const text of [
      "fix the login bug", "버그 고쳐줘", "run the tests and report", "what does this function do?",
      "승인은 계획 작성까지만 허가하는 것이고, 실행은 별도로 /ulw-execute로 시작합니다",
    ]) await gate.observeUserPrompt(A, prompt(text))
    expect((await gate.stateFor(A)).hasUserRequested("ulw-plan")).toBe(false)
  })
})

describe("sessions", () => {
  test("state is per session and forget drops it", async () => {
    const gate = tracker()
    await gate.observeUserPrompt(A, prompt("ulw-plan"))
    await gate.observeToolCall(A, { tool: "write", input: { path: ".opencode-omo/plans/a.md" } })
    expect((await gate.stateFor(B)).hasUserRequested("ulw-plan")).toBe(false)
    expect((await gate.stateFor(B)).hasPlanArtifact()).toBe(false)
    await gate.forget(A)
    expect((await gate.stateFor(A)).hasUserRequested("ulw-plan")).toBe(false)
    expect((await gate.stateFor(A)).planArtifactReferences()).toEqual([])
  })

  test("a tool result queued after forget does not recreate the key", async () => {
    const gate = tracker()
    await gate.observeToolCall(A, { tool: "write", input: { path: ".opencode-omo/plans/a.md" } })
    const forgotten = gate.forget(A)
    const late = gate.observeToolCall(A, { tool: "write", input: { path: ".opencode-omo/plans/b.md" } })
    await Promise.all([forgotten, late])
    expect(gate.host.store.has("plan-gate:ses_a")).toBe(false)
  })
})

describe("storage", () => {
  test("concurrent updates of one session are all kept", async () => {
    const gate = tracker()
    const paths = Array.from({ length: 12 }, (_, index) => `.opencode-omo/plans/p${index}.md`)
    await Promise.all([
      ...paths.map((path) => gate.observeToolCall(A, { tool: "write", input: { path } })),
      gate.observeUserPrompt(A, prompt("ulw-plan")),
      gate.observeToolCall(A, { tool: "skill", input: { id: "ulw-execute" } }),
    ])
    const state = await gate.stateFor(A)
    expect(state.planArtifactReferences().map((reference) => reference.path).sort()).toEqual(paths.toSorted())
    expect(state.planArtifactReferences().map((reference) => reference.lastTouchedAt).sort((a, b) => a - b)).toEqual(paths.map((_, index) => index + 1))
    expect(state.hasUserRequested("ulw-plan")).toBe(true)
    expect(state.hasInvoked("ulw-execute")).toBe(true)
  })

  test("stateFor sees an update queued before it that has not been written yet", async () => {
    const host = createFakeServerContext()
    const write = Promise.withResolvers<void>()
    const gate = createPlanGateTracker({
      ...host.context.storage,
      set: async (key, value) => {
        await write.promise
        await host.context.storage.set(key, value)
      },
    })
    const observed = gate.observeToolCall(A, { tool: "write", input: { path: ".opencode-omo/plans/a.md" } })
    const state = gate.stateFor(A)
    write.resolve()
    await observed
    expect((await state).planArtifactReferences()).toEqual([{ path: ".opencode-omo/plans/a.md", count: 1, lastTouchedAt: 1 }])
  })

  test("a new tracker on the same storage keeps the state, as after a restart or a plugin reload", async () => {
    const gate = tracker()
    await gate.observeUserPrompt(A, prompt("ulw-plan"))
    await gate.observeToolCall(A, { tool: "write", input: { path: ".opencode-omo/plans/a.md" } })
    const reloaded = await createPlanGateTracker(gate.host.context.storage).stateFor(A)
    expect(reloaded.hasUserRequested("ulw-plan")).toBe(true)
    expect(reloaded.planArtifactReferences()).toEqual([{ path: ".opencode-omo/plans/a.md", count: 1, lastTouchedAt: 1 }])
    expect([...gate.host.store.keys()]).toEqual(["plan-gate:ses_a"])
  })

  test("calls that record nothing do not write, and a malformed stored value reads as an empty state", async () => {
    const gate = tracker()
    await gate.observeToolCall(A, { tool: "grep", input: { pattern: "x" } })
    await gate.observeUserPrompt(A, prompt("fix the login bug"))
    expect(gate.host.store.size).toBe(0)
    gate.host.store.set("plan-gate:ses_a", { invoked: "ulw-execute", planTouches: [{ path: 1 }] })
    const state = await gate.stateFor(A)
    expect(state.hasInvoked("ulw-execute")).toBe(false)
    expect(state.hasPlanArtifact()).toBe(false)
  })
})
