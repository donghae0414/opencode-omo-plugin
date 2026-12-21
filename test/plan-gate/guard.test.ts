import { describe, expect, test } from "bun:test"
import {
  AGENT_INVOCATION_CONDITIONS, EMPTY_SKILL_INVOCATIONS, PLAN_GATED_AGENT_NAMES, evaluateInvocationGuard, invocationConditionForAgent,
} from "../../src/plan-gate/guard"
import type { PlanArtifactReference, SkillInvocationState } from "../../src/plan-gate/guard"

function stateOf(opts: {
  readonly invoked?: readonly string[]
  readonly requested?: readonly string[]
  readonly artifact?: boolean
  readonly references?: readonly PlanArtifactReference[]
}): SkillInvocationState {
  return {
    hasInvoked: (name) => (opts.invoked ?? []).includes(name),
    hasUserRequested: (name) => (opts.requested ?? []).includes(name),
    hasPlanArtifact: () => opts.artifact ?? false,
    planArtifactReferences: () => opts.references ?? [],
  }
}

function denial(agent: string, state: SkillInvocationState) {
  const verdict = evaluateInvocationGuard(agent, state)
  if (verdict.kind !== "deny") throw new Error(`expected deny, got ${verdict.kind}`)
  return verdict.message
}

describe("plan-gate conditions", () => {
  test("plan-consultant and plan-reviewer need a ulw-plan request and a plan file, and are forbidden after ulw-execute", () => {
    expect([...PLAN_GATED_AGENT_NAMES].sort()).toEqual(["plan-consultant", "plan-reviewer"])
    for (const name of ["plan-consultant", "plan-reviewer"] as const) {
      expect(AGENT_INVOCATION_CONDITIONS[name]).toEqual({
        requiresSkills: ["ulw-plan"], requiresPlanArtifact: true, forbidsSkills: ["ulw-execute"],
      })
    }
  })

  test("other agents have no condition and are always allowed", () => {
    expect(invocationConditionForAgent("explore")).toBeUndefined()
    expect(evaluateInvocationGuard("explore", stateOf({})).kind).toBe("allow")
  })
})

describe("evaluateInvocationGuard", () => {
  test("an empty session is denied and the denial names the user-driven ulw-plan unlock", () => {
    for (const agent of ["plan-consultant", "plan-reviewer"]) {
      const message = denial(agent, stateOf({}))
      expect(message).toContain(`Agent "${agent}" is plan-gated: it is available only after the user explicitly requests the ulw-plan workflow`)
      expect(message).toContain("by attaching the ulw-plan skill to their prompt (/skills) or by asking for a plan in their own words.")
    }
  })

  test("a model-side ulw-plan invocation without a user request is denied even with a plan file", () => {
    expect(denial("plan-reviewer", stateOf({ invoked: ["ulw-plan"], artifact: true }))).toContain("no such request was made")
  })

  test("a user request without a plan file is denied and names .opencode-omo/plans", () => {
    const message = denial("plan-consultant", stateOf({ requested: ["ulw-plan"] }))
    expect(message).toContain("no plan artifact (.opencode-omo/plans/*.md) was touched in this session")
  })

  test("a user request and a plan file allow the spawn", () => {
    expect(evaluateInvocationGuard("plan-reviewer", stateOf({ requested: ["ulw-plan"], artifact: true })).kind).toBe("allow")
  })

  test("ulw-execute denies even an otherwise open gate and does not advertise an unlock", () => {
    const message = denial("plan-reviewer", stateOf({ requested: ["ulw-plan"], artifact: true, invoked: ["ulw-execute"] }))
    expect(message).toContain("the ulw-execute skill was already invoked in this session")
    expect(message).not.toContain("attaching the ulw-plan skill")
  })

  test("the ulw-execute denial wins over a missing request", () => {
    expect(denial("plan-reviewer", stateOf({ invoked: ["ulw-execute"] }))).toContain("ulw-execute skill was already invoked")
  })
})

describe("empty state", () => {
  test("reports no plan file and no references", () => {
    expect(EMPTY_SKILL_INVOCATIONS.hasPlanArtifact()).toBe(false)
    expect(EMPTY_SKILL_INVOCATIONS.planArtifactReferences()).toEqual([])
  })
})
