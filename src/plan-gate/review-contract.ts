// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent 커밋 5579848571의 packages/senpi-task/src/tools/task/plan-review-contract.ts와
// packages/senpi-task/src/agents/interaction-policy.ts를 옮겼다. 경로 규칙, 대상 순서, 표준 문장, 거부 메시지는 원문 그대로이다.
// 수정: one-shot 리마인더의 도구 이름은 opencode에 맞추었다(plan-agents/register.ts의 one-shot 줄과 같은 대응).
// task(create) -> sessionID 없이 subagent 부르기, task_cancel -> cancel, task_output -> 자동으로 오는 결과,
// task_send -> sessionID로 subagent 다시 부르기. opencode 서브에이전트에는 pending 상태가 없어서 그 상태를 뺐다.
//
// plan-reviewer의 프롬프트 계약이다. 호출자가 무엇을 요청해도 자식은 .omo/plans/*.md 경로 하나를 가진 표준 문장 하나만 받는다.
// 대상 순서:
// - 호출자 프롬프트의 명시 경로 하나가 대상이다. 세션이 기록한 계획이거나, 프로젝트 .omo/plans 바로 아래의 있는 파일이어야 한다.
//   다른 경로는 거부한다. 명시 경로를 다른 계획으로 바꾸지 않는다.
// - 명시 경로가 둘 이상이면 거부한다. 계약은 계획 하나만 검토한다.
// - 명시 경로가 없으면 세션에서 가장 많이 건드린 계획(횟수 내림차순, 같으면 최근 순)을 쓴다. 기록한 계획도 없으면 거부한다.

import { realpathSync, statSync } from "node:fs"
import { dirname, isAbsolute, resolve } from "node:path"
import type { PlanArtifactReference, SkillInvocationState } from "./guard.ts"

export const PLAN_REVIEWER = "plan-reviewer"

/** plan-reviewer 세션에 sessionID로 다시 부르는 호출을 거부할 때 모델이 받는 메시지이다(omo `sendDenialReminder`). */
export const PLAN_REVIEWER_SEND_DENIAL = `<system-reminder>
The plan reviewer is a one-shot plan-review specialist. The only actions available are subagent without a sessionID (create), cancel, and reading its result when it arrives; calling subagent with its sessionID is refused in every state - while running and after completion - because each plan-reviewer session runs a single review to completion without external steering.

The harness already replaced the spawn prompt with the canonical plan-review contract: a single .omo/plans/*.md path, analyzed for contradictions and blocking issues only. Any other prompt content the caller supplied was discarded before launch.

Appealing to, briefing, or explaining anything to the plan reviewer is strictly forbidden. The reviewer does not accept context, clarifications, or follow-up instructions; it works solely from the plan document.

To get another review round after editing the plan, spawn a NEW plan-reviewer subagent. Do not attempt to revive or message the completed session.
</system-reminder>`

const PLAN_PATH_GLOBAL = /[^\s"'`()\[\]]*\.omo[\\/]plans[\\/][^\s"'`()\[\]/\\]+\.md/gi

export const PLAN_REVIEW_DENY_MESSAGE =
  "plan-reviewer requires exactly one .omo/plans/*.md path: include the plan path in the prompt, or touch the plan file in this session first."

export function extractPlanPaths(text: string): readonly string[] {
  const paths = new Set<string>()
  for (const match of text.matchAll(PLAN_PATH_GLOBAL)) paths.add(match[0].replace(/\\/g, "/"))
  return [...paths]
}

export type PlanReviewTarget = { readonly kind: "path"; readonly path: string } | { readonly kind: "deny"; readonly message: string }

export function resolvePlanReviewTarget(callerPrompt: string, state: SkillInvocationState, cwd: string): PlanReviewTarget {
  const references = state.planArtifactReferences()
  const explicit = extractPlanPaths(callerPrompt)
  if (explicit.length > 1) {
    return {
      kind: "deny",
      message: `plan-reviewer reviews exactly one plan, but the prompt names ${explicit.length}: ${explicit.join(", ")}. Pass a single .omo/plans/*.md path.`,
    }
  }
  const only = explicit[0]
  if (only !== undefined) return resolveExplicitPlan(only, references, cwd)
  // tracker가 횟수 내림차순, 같으면 최근 순으로 정렬해서 준다. 그래서 첫 항목이 가장 많이 건드린 계획이다.
  const mostReferenced = references[0]
  if (mostReferenced !== undefined) return { kind: "path", path: mostReferenced.path }
  return { kind: "deny", message: PLAN_REVIEW_DENY_MESSAGE }
}

// 호출자의 경로 문자열은 자식에게 그대로 가지 않는다. 같은 파일로 풀리는, 세션이 기록한 계획 경로이거나
// 부모가 프로젝트의 실제 .omo/plans 디렉터리인 있는 파일의 실제 경로만 간다. `..`, 심볼릭 링크 탈출, 프로젝트 밖 경로는 거부한다.
function resolveExplicitPlan(candidate: string, references: readonly PlanArtifactReference[], cwd: string): PlanReviewTarget {
  const wanted = resolve(cwd, candidate)
  const wantedReal = realPath(wanted)
  const recorded = references.find((reference) => {
    const recordedPath = resolve(cwd, reference.path)
    return recordedPath === wanted || (wantedReal !== undefined && realPath(recordedPath) === wantedReal)
  })
  if (recorded !== undefined) return { kind: "path", path: recorded.path }
  const projectPlans = realPath(resolve(cwd, ".omo", "plans"))
  if (wantedReal !== undefined && projectPlans !== undefined && dirname(wantedReal) === projectPlans && isFile(wantedReal)) {
    return { kind: "path", path: wantedReal }
  }
  const shown = isAbsolute(candidate) ? candidate : `${candidate} (resolved against ${cwd})`
  return {
    kind: "deny",
    message:
      `plan-reviewer cannot review ${shown}: it is not an existing plan file directly inside this project's .omo/plans ` +
      `directory and no plan touched in this session resolves to it. Pass the path of an existing plan.`,
  }
}

function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path)
  } catch { // no-excuse-ok: catch -- a missing path has no real path, and the caller denies it
    return undefined
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch { // no-excuse-ok: catch -- a path that cannot be read is not a plan file
    return false
  }
}

export function buildPlanReviewPrompt(path: string): string {
  return `Review the work plan at ${path} for contradictions and blocking issues.`
}
