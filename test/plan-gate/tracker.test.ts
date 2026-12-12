import { describe, expect, test } from "bun:test"
import { createPlanGateTracker } from "../../src/plan-gate/tracker"

const A = "ses_a"
const B = "ses_b"

const prompt = (text: string, skills: readonly string[] = []) => ({ text, skills })

describe("invoked channel", () => {
  test("the skill tool and a SKILL.md read record the loaded skill", () => {
    const tracker = createPlanGateTracker()
    tracker.observeToolCall(A, { tool: "skill", input: { id: "ulw-execute" } })
    tracker.observeToolCall(A, { tool: "read", input: { path: "/home/u/.agents/skills/ulw-plan/SKILL.md" } })
    tracker.observeToolCall(A, { tool: "read", input: { path: "C:\\repo\\skills\\ulw-loop\\SKILL.md" } })
    const state = tracker.stateFor(A)
    expect(["ulw-execute", "ulw-plan", "ulw-loop"].map(state.hasInvoked)).toEqual([true, true, true])
    expect(state.hasUserRequested("ulw-plan")).toBe(false)
  })

  test("other reads and other tools naming a skill path record nothing", () => {
    const tracker = createPlanGateTracker()
    tracker.observeToolCall(A, { tool: "read", input: { path: "src/skills/ulw-plan/README.md" } })
    tracker.observeToolCall(A, { tool: "write", input: { path: "/repo/skills/ulw-execute/SKILL.md" } })
    tracker.observeToolCall(A, { tool: "grep", input: { pattern: "ulw-execute" } })
    expect(tracker.stateFor(A).hasInvoked("ulw-plan")).toBe(false)
    expect(tracker.stateFor(A).hasInvoked("ulw-execute")).toBe(false)
  })
})

describe("plan artifact channel", () => {
  test("read, write and edit of a .omo/plans markdown file at any root count, other paths do not", () => {
    const tracker = createPlanGateTracker()
    tracker.observeToolCall(A, { tool: "write", input: { path: "/wt/feature/.omo/plans/alpha.md" } })
    tracker.observeToolCall(A, { tool: "edit", input: { path: ".omo/plans/alpha.md" } })
    tracker.observeToolCall(A, { tool: "read", input: { path: "/repo/.omo/plans/beta.md" } })
    tracker.observeToolCall(A, { tool: "write", input: { path: "/repo/.omo/plans/notes.txt" } })
    tracker.observeToolCall(A, { tool: "write", input: { path: "/repo/plans/gamma.md" } })
    tracker.observeToolCall(A, { tool: "shell", input: { command: "cat .omo/plans/alpha.md" } })
    expect(tracker.stateFor(A).planArtifactReferences().map((reference) => reference.path).sort()).toEqual([
      ".omo/plans/alpha.md", "/repo/.omo/plans/beta.md", "/wt/feature/.omo/plans/alpha.md",
    ])
  })

  test("a patch counts each distinct plan path once per call", () => {
    const tracker = createPlanGateTracker()
    const patchText = [
      "*** Begin Patch",
      "*** Add File: .omo/plans/alpha.md",
      "+# plan",
      "*** Update File: .omo/plans/alpha.md",
      "*** Update File: /repo/.omo/plans/beta.md",
      "*** End Patch",
    ].join("\n")
    tracker.observeToolCall(A, { tool: "patch", input: { patchText } })
    expect(tracker.stateFor(A).planArtifactReferences().map(({ path, count }) => [path, count])).toEqual([
      [".omo/plans/beta.md", 1], [".omo/plans/alpha.md", 1],
    ])
  })

  test("references sort by count, then by the latest touch; windows separators merge with posix ones", () => {
    const tracker = createPlanGateTracker()
    tracker.observeToolCall(A, { tool: "read", input: { path: "/repo/.omo/plans/a.md" } })
    tracker.observeToolCall(A, { tool: "read", input: { path: "/repo/.omo/plans/b.md" } })
    expect(tracker.stateFor(A).planArtifactReferences()[0]?.path).toBe("/repo/.omo/plans/b.md")
    tracker.observeToolCall(A, { tool: "edit", input: { path: "\\repo\\.omo\\plans\\a.md" } })
    expect(tracker.stateFor(A).planArtifactReferences().map(({ path, count }) => [path, count])).toEqual([
      ["/repo/.omo/plans/a.md", 2], ["/repo/.omo/plans/b.md", 1],
    ])
  })
})

describe("user-request channel", () => {
  test("the ulw-plan token counts as a request but not as an invocation", () => {
    const tracker = createPlanGateTracker()
    tracker.observeUserPrompt(A, prompt("let's do this with ulw plan"))
    expect(tracker.stateFor(A).hasUserRequested("ulw-plan")).toBe(true)
    expect(tracker.stateFor(A).hasInvoked("ulw-plan")).toBe(false)
  })

  test("an attached skill counts as both an invocation and a request", () => {
    const tracker = createPlanGateTracker()
    tracker.observeUserPrompt(A, prompt("go", ["ulw-execute"]))
    expect(tracker.stateFor(A).hasInvoked("ulw-execute")).toBe(true)
    expect(tracker.stateFor(A).hasUserRequested("ulw-execute")).toBe(true)
  })

  test("a mention only inside injected ultrawork or system-reminder blocks is not a request", () => {
    const tracker = createPlanGateTracker()
    tracker.observeUserPrompt(A, prompt("<ultrawork-mode>use ulw-plan, make a plan first</ultrawork-mode>fix it"))
    tracker.observeUserPrompt(A, prompt("<system-reminder>run ulw-plan</system-reminder>"))
    expect(tracker.stateFor(A).hasUserRequested("ulw-plan")).toBe(false)
  })

  for (const text of [
    "plan this before coding", "make a plan first", "계획부터 세워줘", "작업 계획을 먼저 세우자",
    "before you code, write a work plan", "계획 작성해줘",
  ]) {
    test(`own words "${text}" count as a ulw-plan request`, () => {
      const tracker = createPlanGateTracker()
      tracker.observeUserPrompt(A, prompt(text))
      expect(tracker.stateFor(A).hasUserRequested("ulw-plan")).toBe(true)
    })
  }

  test("ordinary instructions and a pasted transcript that only mentions plan writing are not requests", () => {
    const tracker = createPlanGateTracker()
    for (const text of [
      "fix the login bug", "버그 고쳐줘", "run the tests and report", "what does this function do?",
      "승인은 계획 작성까지만 허가하는 것이고, 실행은 별도로 /ulw-execute로 시작합니다",
    ]) tracker.observeUserPrompt(A, prompt(text))
    expect(tracker.stateFor(A).hasUserRequested("ulw-plan")).toBe(false)
  })
})

describe("sessions", () => {
  test("state is per session and forget drops it", () => {
    const tracker = createPlanGateTracker()
    tracker.observeUserPrompt(A, prompt("ulw-plan"))
    tracker.observeToolCall(A, { tool: "write", input: { path: ".omo/plans/a.md" } })
    expect(tracker.stateFor(B).hasUserRequested("ulw-plan")).toBe(false)
    expect(tracker.stateFor(B).hasPlanArtifact()).toBe(false)
    tracker.forget(A)
    expect(tracker.stateFor(A).hasUserRequested("ulw-plan")).toBe(false)
    expect(tracker.stateFor(A).planArtifactReferences()).toEqual([])
  })
})
