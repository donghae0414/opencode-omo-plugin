// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent 커밋 428ec99350의 packages/senpi-task/src/agents/invocation-guard.ts를 옮겼다. 조건 표와 판정은 원문 그대로이다.
// 수정: 거부 메시지의 `running /skill:<이름>`은 opencode에서 사용자가 하는 방법(`attaching the <이름> skill to their prompt (/skills)`)으로 바꾸었다(오너 결정). 나머지 메시지는 원문 그대로이다.
// plan 게이트 에이전트(plan-consultant, plan-reviewer)는 실행을 시작하기 전의 계획 검토에만 쓴다. 게이트는 엄격하다.
// 사용자가 ulw-plan 워크플로를 직접 요청해야 하고(모델이 SKILL.md를 읽은 것은 증거가 아님), 계획 파일을 건드려야 하고,
// 이미 실행(ulw-execute)을 시작한 세션이면 안 된다. 이 모듈은 조건 표와 순수 판정만 가진다. 세션 상태는 tracker가 준다.

export type AgentInvocationCondition = {
  readonly requiresSkills: readonly string[]
  readonly requiresPlanArtifact: boolean
  readonly forbidsSkills: readonly string[]
}

export const AGENT_INVOCATION_CONDITIONS = {
  "plan-consultant": { requiresSkills: ["ulw-plan"], requiresPlanArtifact: true, forbidsSkills: ["ulw-execute"] },
  "plan-reviewer": { requiresSkills: ["ulw-plan"], requiresPlanArtifact: true, forbidsSkills: ["ulw-execute"] },
} as const satisfies Readonly<Record<string, AgentInvocationCondition>>

const CONDITIONS: Readonly<Record<string, AgentInvocationCondition>> = AGENT_INVOCATION_CONDITIONS

export const PLAN_GATED_AGENT_NAMES: ReadonlySet<string> = new Set(Object.keys(AGENT_INVOCATION_CONDITIONS))

/** 세션에서 건드린 계획 파일 경로 하나이다. `lastTouchedAt`은 시각이 아니고 tracker의 순번이다. 그래서 순서는 시계 해상도와 상관없다. */
export type PlanArtifactReference = {
  readonly path: string
  readonly count: number
  readonly lastTouchedAt: number
}

/**
 * 세션 하나의 스킬 호출 상태이다.
 * - `hasInvoked`: 모든 호출 경로(스킬 로드, SKILL.md 읽기, 사용자 스킬 첨부)를 본다. 금지 조건에만 쓴다.
 * - `hasUserRequested`: 사용자 입력만 본다. 모델이 만들 수 없다. 필요 조건은 이 값만 채운다.
 * - `hasPlanArtifact`: 이 세션에서 `.opencode-omo/plans/*.md` 파일(어느 루트이든)을 건드렸는지 알려 준다.
 * - `planArtifactReferences`: 경로별 횟수이다. 횟수 내림차순, 같으면 최근 순이다. plan-reviewer 계약이 경로 없는 호출의 계획을 고를 때만 쓴다.
 *   ulw-execute는 이 값으로 계획을 고르지 않는다.
 */
export type SkillInvocationState = {
  readonly hasInvoked: (skill: string) => boolean
  readonly hasUserRequested: (skill: string) => boolean
  readonly hasPlanArtifact: () => boolean
  readonly planArtifactReferences: () => readonly PlanArtifactReference[]
}

export const EMPTY_SKILL_INVOCATIONS: SkillInvocationState = {
  hasInvoked: () => false,
  hasUserRequested: () => false,
  hasPlanArtifact: () => false,
  planArtifactReferences: () => [],
}

export type InvocationGuardVerdict = { readonly kind: "allow" } | { readonly kind: "deny"; readonly message: string }

export function invocationConditionForAgent(agentName: string): AgentInvocationCondition | undefined {
  return CONDITIONS[agentName]
}

export function evaluateInvocationGuard(agentName: string, state: SkillInvocationState): InvocationGuardVerdict {
  const condition = invocationConditionForAgent(agentName)
  if (condition === undefined) return { kind: "allow" }

  // 금지 스킬이 빠진 조건보다 먼저이다. ulw-execute를 시작했으면 이 세션의 계획 검토는 끝났다. 그래서 계획 검토 준비를 안내하면 틀린다.
  const violated = condition.forbidsSkills.find((skill) => state.hasInvoked(skill))
  if (violated !== undefined) {
    return {
      kind: "deny",
      message:
        `Agent "${agentName}" is plan-gated and cannot be spawned: the ${violated} skill was already invoked in this session, ` +
        `so plan review is no longer available. Continue the work directly or choose another agent.`,
    }
  }

  // 필요 조건은 사용자 요청이다. 모델의 호출은 세지 않는다. 거부 메시지는 사용자만 할 수 있는 방법을 알려 준다.
  // 그래서 모델은 같은 호출을 되풀이하지 않고, 게이트를 스스로 열 수도 없다.
  const missing = condition.requiresSkills.filter((skill) => !state.hasUserRequested(skill))
  if (missing.length > 0) {
    const names = missing.join(", ")
    return {
      kind: "deny",
      message:
        `Agent "${agentName}" is plan-gated: it is available only after the user explicitly requests the ${names} ` +
        `workflow in this session, and no such request was made. Do not attempt to unlock this gate yourself - retrying ` +
        `this spawn will keep failing. Continue without plan review (self-review instead), or ask the user to start the ` +
        `workflow themselves by attaching the ${names} skill to their prompt (/skills) or by asking for a plan in their own words.`,
    }
  }

  if (condition.requiresPlanArtifact && !state.hasPlanArtifact()) {
    return {
      kind: "deny",
      message:
        `Agent "${agentName}" is plan-gated: no plan artifact (.opencode-omo/plans/*.md) was touched in this session, so there is no ` +
        `plan to review yet. Complete the ${condition.requiresSkills.join(", ")} workflow so it produces a plan file, then retry.`,
    }
  }

  return { kind: "allow" }
}
