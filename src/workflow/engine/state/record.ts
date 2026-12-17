// omo packages/senpi-task/src/state/record.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 어댑터가 쓰는 선언만 옮겼다.
import { createTaskId } from "./id"
import type { TaskRecord, TaskRecordInput } from "./types"

export function createTaskRecord(input: TaskRecordInput, nowMs?: number): TaskRecord {
  const timestamp = new Date().toISOString()
  const {
    agent_type,
    category,
    depth,
    description,
    execution_mode,
    model,
    name,
    parent_session_id,
    resolved_model,
    root_session_id,
    task_summary,
    notify_on_terminal,
    owner,
  } = input
  return {
    task_id: input.task_id ?? (nowMs === undefined ? createTaskId() : createTaskId(nowMs)),
    status: "pending",
    residency_state: "resident",
    parent_session_id,
    root_session_id,
    depth,
    execution_mode,
    model,
    notify_on_terminal,
    created_at: timestamp,
    updated_at: timestamp,
    notification: {
      run_epoch: 0,
      notified_epoch: -1,
    },
    run_start_epoch: 0,
    ...(name === undefined ? {} : { name }),
    ...(task_summary === undefined ? {} : { task_summary }),
    ...(description === undefined ? {} : { description }),
    ...(agent_type === undefined ? {} : { agent_type }),
    ...(category === undefined ? {} : { category }),
    ...(resolved_model === undefined ? {} : { resolved_model }),
    ...(owner === undefined ? {} : { owner }),
  }
}
