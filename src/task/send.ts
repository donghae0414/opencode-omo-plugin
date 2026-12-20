// omo packages/senpi-task/src/tools/control/{send,send-schema,send-results}.ts (oh-my-openagent 26b30fd7af)에서 옮겼다. 모델이 읽는 결과
// 문장은 원문 그대로이다.
// 수정:
// - team 도구가 없으므로(harness-status의 team 행) team member 주소, 구조화 메시지(shutdown), `team_run_id`, `summary`를 뺐다.
// - 이 어댑터의 자식에는 "resumed, waiting for input" 상태가 없으므로 `redispatch`를 뺐다. 그래서 `message`는 꼭 있어야 한다.
// - 설명과 `to` 설명에서 team과 뺀 인자를 말하는 문장을 뺐다. 나머지 문장은 원문 그대로이다.
// - 늦은 결과 전달(`deliverLateOutcome`)은 없다. omo도 그것을 넘기지 않으면 결과가 나올 때까지 기다린다.
import type { SendOutcome } from "../workflow/engine/steering"
import type { OpencodeTaskManager } from "../workflow/adapter/types"
import { Type, type ParamsValue } from "../workflow/tool/dag-tool-params"

export const TASK_SEND_TOOL_NAME = "task_send"

export const TASK_SEND_DESCRIPTION = [
  "Send a message to a child task, keyed by to.",
  "Plain-text messages steer a running child immediately when nothing is ahead of them; while earlier messages are queued or draining, or the child is still launching, suspended or unresponsive, the message is queued and delivered in order.",
  "A plain-text message to a parked in-process or detached RPC child with a transcript and recorded launch spec resumes that session after eligible finished runs. Killed, cancelled, and lost children never revive; unfinished parked children automatically resume or end within the recovery budget.",
  "Addressing: a child task id/name goes to the live session.",
  "Cross-session: a child owned by another session is not found unless you pass all_scope=true.",
  "One-shot agents (plan-reviewer) always refuse task_send in every state; spawn a new plan-reviewer instead.",
].join(" ")

const params = Type.Object({
  to: Type.String({ description: "Child task id/name." }),
  message: Type.String({ description: "The instruction or context to deliver." }),
  all_scope: Type.Optional(
    Type.Boolean({ description: "Allow messaging a child owned by another session. Off by default." }),
  ),
})

export const TaskSendParams = params.schema
export type TaskSendInput = ParamsValue<typeof params>

export type SendResultDetails =
  | { readonly kind: "unresponsive"; readonly task_id: string; readonly retryable: true; readonly reason: string }
  | { readonly kind: "steered"; readonly task_id: string; readonly status: string; readonly delivered: "steer" }
  | { readonly kind: "revived"; readonly task_id: string; readonly run_epoch: number }
  | { readonly kind: "capacity_deferred"; readonly task_id: string; readonly reason: string }
  | { readonly kind: "queued"; readonly task_id: string; readonly queue_position: number }
  | { readonly kind: "not_continuable"; readonly task_id: string; readonly reason: string; readonly suggestion: string }
  | { readonly kind: "one_shot_agent"; readonly task_id: string; readonly agent: string; readonly message: string }
  | { readonly kind: "not_found"; readonly reason: string; readonly known_tasks: readonly string[] }
  | { readonly kind: "aborted"; readonly to: string }

export type TaskSendResult = { readonly text: string; readonly details: SendResultDetails }

type SendManager = Pick<OpencodeTaskManager, "sendToTask" | "list">

// The same sentence on every not-found answer of a call without all_scope, whatever exists.
const OTHER_SESSION_HINT = "A task of another session is reached only with all_scope: true."

const result = (text: string, details: SendResultDetails): TaskSendResult => ({ text, details })

export async function runTaskSend(manager: SendManager, params: TaskSendInput, callerSessionId: string, signal?: AbortSignal):
  Promise<TaskSendResult> {
  if (signal?.aborted === true) {
    return result(`Not sent to ${params.to}: the turn was aborted before the message went out.`, { kind: "aborted", to: params.to })
  }
  const allScope = params.all_scope === true
  const outcome = await manager.sendToTask({
    idOrName: params.to, message: params.message, callerSessionId, ...(allScope ? { allScope: true } : {}),
  })
  if (outcome.kind === "not_found") return notFound(manager, outcome.reason, callerSessionId, allScope)
  return mapSendOutcome(outcome)
}

function notFound(manager: SendManager, reason: string, callerSessionId: string, allScope: boolean): TaskSendResult {
  const known = manager.list({ scope: "parent-session", session_id: callerSessionId })
    .map((listed) => listed.record.name ?? listed.record.task_id)
  const listText = known.length > 0 ? ` Known tasks in this session: ${known.join(", ")}.` : ""
  const hint = allScope ? "" : ` ${OTHER_SESSION_HINT}`
  return result(`${reason}${listText}${hint}`, { kind: "not_found", reason, known_tasks: known })
}

/** omo send-results.ts `mapSendOutcome` 중 이 어댑터의 `sendToTask`가 돌려주는 결과이다. 다른 결과는 이 어댑터에서 나오지 않는다. */
function mapSendOutcome(outcome: Exclude<SendOutcome, { readonly kind: "not_found" }>): TaskSendResult {
  switch (outcome.kind) {
    case "unresponsive":
      return result(outcome.reason, outcome)
    case "steered":
      return result(`Delivered to ${outcome.task_id} as ${outcome.delivered}.`, {
        kind: "steered", task_id: outcome.task_id, status: outcome.status, delivered: "steer",
      })
    case "revived":
      return result(`Revived ${outcome.task_id} (run epoch ${outcome.run_epoch}).`, {
        kind: "revived", task_id: outcome.task_id, run_epoch: outcome.run_epoch,
      })
    case "capacity_deferred":
      return result(outcome.reason, { kind: "capacity_deferred", task_id: outcome.task_id, reason: outcome.reason })
    case "queued":
      return result(`Queued for ${outcome.task_id} at position ${outcome.queue_position}.`, {
        kind: "queued", task_id: outcome.task_id, queue_position: outcome.queue_position,
      })
    case "not_continuable":
      return result(`${outcome.reason} ${outcome.suggestion}`, {
        kind: "not_continuable", task_id: outcome.task_id, reason: outcome.reason, suggestion: outcome.suggestion,
      })
    case "one_shot_agent":
      return result(outcome.message, { kind: "one_shot_agent", task_id: outcome.task_id, agent: outcome.agent, message: outcome.message })
    default:
      throw new Error(`task_send: unexpected outcome ${outcome.kind}`)
  }
}
