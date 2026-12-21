import { curatedReadTools, registerCuratedAgent } from "../agents/curated.ts"
import { REMOTE_RESEARCH } from "../agents/remote-research.ts"
import { PLAN_CONSULTANT, PLAN_CONSULTANT_DESCRIPTION, buildPlanConsultantPrompt } from "./plan-consultant.ts"
import { PLAN_REVIEWER, PLAN_REVIEWER_DESCRIPTION, PLAN_REVIEWER_PROMPT } from "./plan-reviewer.ts"

/**
 * omo의 plan-consultant와 plan-reviewer를 큐레이션된 읽기 전용 서브에이전트로 등록한다. 호출 조건은 plan 게이트가 본다.
 * 모델을 두지 않는다. 그래서 opencode 설정의 `agents.<id>.model`이 있으면 그 모델, 없으면 호출한 세션의 모델로 실행한다.
 * omo처럼 일반 에이전트 목록에 보이지 않도록 숨긴다. `task` 도구 설명은 두 에이전트를 일반 목록 대신 omo의 두 줄로 보여 준다
 * (`src/task/description.ts`).
 */
export async function registerPlanAgents(ctx: Parameters<typeof registerCuratedAgent>[0], lspTools: readonly string[], research: boolean) {
  const tools = curatedReadTools(lspTools, research ? REMOTE_RESEARCH : undefined)
  const agents = [
    [PLAN_CONSULTANT, PLAN_CONSULTANT_DESCRIPTION, buildPlanConsultantPrompt(research)],
    [PLAN_REVIEWER, PLAN_REVIEWER_DESCRIPTION, PLAN_REVIEWER_PROMPT],
  ] as const
  for (const [id, description, system] of agents) {
    await registerCuratedAgent(ctx, {
      id,
      tools,
      configure(item) {
        item.description = description
        item.system = system
        item.mode = "subagent"
        item.hidden = true
      },
    })
  }
}
