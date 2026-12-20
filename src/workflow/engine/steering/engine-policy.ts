// omo packages/senpi-task/src/steering/engine-policy.ts (oh-my-openagent 26b30fd7af)에서 task_send가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 다만 `notContinuableReason`의 persisted_only·rpc_detached 분기는 opencode 세션에 없는 상태이므로 옮기지 않았다.
import { interactionPolicyForAgent } from "../agents/interaction-policy"
import type { TaskRecord } from "../state"
import type { SendOutcome } from "./types"

const NOT_FOUND_SUGGESTION = "Use /tasks to see available tasks, or task_output to read a known task."

/** omo steering/engine.ts `TASK_OUTPUT_SUGGESTION`이다. */
export const TASK_OUTPUT_SUGGESTION = "Use task_output to read the final result."

export function sendNotFound(idOrName: string): SendOutcome {
  return { kind: "not_found", reason: `No task found for "${idOrName}".`, suggestion: NOT_FOUND_SUGGESTION }
}

export function oneShotPolicyDenial(record: TaskRecord): SendOutcome | undefined {
  const agentType = record.agent_type
  if (agentType === undefined) return undefined
  const policy = interactionPolicyForAgent(agentType)
  if (policy?.oneShot !== true) return undefined
  return { kind: "one_shot_agent", task_id: record.task_id, agent: agentType, message: policy.sendDenialReminder }
}

export function notContinuableReason(record: TaskRecord): string {
  if (record.residency_state === "disposed")
    return `Task ${record.task_id} was disposed and can no longer be continued.`
  if (record.residency_state === "evicted")
    return `Task ${record.task_id} was evicted from residency and can no longer be continued.`
  return `Task ${record.task_id} is ${record.status} and can no longer be continued.`
}
