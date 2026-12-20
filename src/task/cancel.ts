// omo packages/senpi-task/src/tools/control/cancel.ts (oh-my-openagent 26b30fd7af)에서 옮겼다. 설명과 결과 문장은 원문 그대로이다.
// 수정: 이 어댑터의 취소는 자식 세션을 interrupt하고 기록을 cancelled로 끝낸다. 연결이 끊긴 자식(`cancel_pending`), 끝난 자식의 놓아 주기(`released`),
// 보내지 못한 메시지 수(`undelivered_messages`)는 opencode 세션에 없어서 그 결과는 나오지 않는다.
import type { OpencodeTaskManager } from "../workflow/adapter/types"
import { Type, type ParamsValue } from "../workflow/tool/dag-tool-params"

export const TASK_CANCEL_TOOL_NAME = "task_cancel"

const params = Type.Object({
  task_id: Type.Optional(
    Type.String({
      description:
        "Task id (st_...) of the child to cancel. Pass task_id or name; when both are given, task_id wins and name is ignored.",
    }),
  ),
  name: Type.Optional(Type.String({ description: "Canonical task name; required if task_id is omitted." })),
  reason: Type.Optional(Type.String({ description: "Optional human-readable reason recorded on the cancelled task." })),
})

export const TaskCancelParams = params.schema
export type TaskCancelInput = ParamsValue<typeof params>

export const TASK_CANCEL_DESCRIPTION = [
  "Cancel a running child task and release its resources; the cancelled status is preserved so task_output can still report the outcome.",
  "Cancel is terminal and NOT resumable. On a child that already finished it is a no-op that reports its unchanged status, except when that child still holds a resident session or queued messages: those are released, reported as kind released.",
  "Use this to end work you no longer need.",
].join(" ")

export type CancelResultDetails =
  | { readonly kind: "cancelled"; readonly task_id: string; readonly previous_status: string; readonly status: string }
  | { readonly kind: "noop"; readonly task_id: string; readonly status: string; readonly reason: string }
  | { readonly kind: "not_found"; readonly reason: string }
  | { readonly kind: "invalid_arguments"; readonly reason: string }

export type TaskCancelResult = { readonly text: string; readonly details: CancelResultDetails }

export async function runTaskCancel(manager: Pick<OpencodeTaskManager, "cancelTask" | "get">, params: TaskCancelInput,
  callerSessionId: string): Promise<TaskCancelResult> {
  const idOrName = params.task_id ?? params.name
  if (idOrName === undefined) {
    const reason = "Provide task_id or name to identify the child task."
    return { text: reason, details: { kind: "invalid_arguments", reason } }
  }
  const outcome = await manager.cancelTask(idOrName, params.reason, { caller: { sessionId: callerSessionId } })
  switch (outcome.kind) {
    case "cancelled": {
      const status = manager.get(outcome.task_id)?.status ?? "cancelled"
      return {
        text: `Cancelled ${outcome.task_id} (was ${outcome.previous_status}, now ${status}).`,
        details: { kind: "cancelled", task_id: outcome.task_id, previous_status: outcome.previous_status, status },
      }
    }
    case "noop":
    case "stale":
      return {
        text: `${outcome.reason} No change.`,
        details: { kind: "noop", task_id: outcome.task_id, status: outcome.status, reason: outcome.reason },
      }
    case "not_found":
      return { text: outcome.reason, details: { kind: "not_found", reason: outcome.reason } }
    case "cancel_pending":
    case "released":
      throw new Error(`task_cancel: unexpected outcome ${outcome.kind}`)
  }
}
