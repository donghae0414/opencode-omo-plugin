// omo packages/senpi-task/src/state/record-types.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import type { DagTaskOwner } from "../dag/owner"
import type { TaskStartFailureRecordFields } from "./start-failure"
import type { ResolvedModelRecord, HostSessionIdentity, ResidencyState, RunnerKind, SuspensionReason, TaskStatus } from "./types"
import type { TaskRunStats } from "./run-stats-types"

/** An interrupt the parent did not request: the host replaced the child's session mid-turn. */
export type TaskInterruptCause = "session_replaced"

export type TaskNotification = {
  readonly run_epoch: number
  readonly notified_epoch: number
}

export type TaskRecordInput = {
  readonly task_id?: string
  readonly name?: string
  readonly parent_session_id: string
  readonly root_session_id: string
  readonly depth: number
  readonly task_summary?: string
  readonly description?: string
  readonly agent_type?: string
  readonly resolved_model?: ResolvedModelRecord
  readonly category?: string
  readonly execution_mode: string
  readonly model: string
  readonly notify_on_terminal: boolean
  readonly owner?: DagTaskOwner
  readonly runner_kind?: RunnerKind
  readonly host_session?: HostSessionIdentity
}

export type RecordedRunPause = {
  readonly parent_session_id: string
  readonly parent_pause_seq: number
  readonly run_ref: { readonly kind: "dag" | "task" | "workpool" | "team"; readonly id: string }
}

export type HostClaim = { readonly pid: number; readonly at: string; readonly start?: string }

export type TaskRecord = TaskRecordInput &
  TaskStartFailureRecordFields & {
    readonly task_id: string
    readonly status: TaskStatus
    readonly residency_state: ResidencyState
    readonly created_at: string
    readonly updated_at: string
    readonly child_session_id?: string
    readonly terminal_at?: string
    readonly run_start_epoch?: number
    readonly spawn_spec?: { readonly version: 1; readonly cwd: string; readonly prompt: string }
    readonly started_at?: string
    readonly host_pid?: number
    /**
     * Stamped by the process named in `host_pid` when it writes a record it owns, and stored only while
     * the record names a host; see lifecycle/owner-process.ts.
     */
    readonly host_claim?: HostClaim
    readonly final_response?: string
    readonly error_message?: string
    readonly run_stats?: TaskRunStats
    readonly notification: TaskNotification
    readonly resumed_run_epoch?: number
    readonly suspension_reason?: SuspensionReason
    // The run that paused this child (senpi#3811): a restarted host re-holds it under exactly this owner.
    readonly run_pause?: RecordedRunPause
    readonly runner_kind?: RunnerKind
    readonly host_session?: HostSessionIdentity
    // task_cancel accepted while the child was unreachable (omo#9403). The cancel is final: every
    // revival reads it and finishes the cancel instead of running the child again.
    readonly cancel_requested?: CancelRequest
  }

export type CancelRequest = {
}
