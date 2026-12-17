// omo packages/senpi-task/src/state/types.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
export type { TaskRunStats } from "./run-stats-types"
export type { TaskRecord, TaskRecordInput } from "./record-types"

export const TASK_STATUSES = [
  "pending",
  "running",
  "paused",
  "completed",
  "error",
  "cancelled",
  "interrupted",
  "lost",
] as const

export type TaskStatus = (typeof TASK_STATUSES)[number]

export const RESIDENCY_STATES = ["resident", "evicted", "disposed", "persisted_only", "rpc_detached"] as const

export type ResidencyState = (typeof RESIDENCY_STATES)[number]

export const RESOLVED_MODEL_SOURCES = ["category", "explicit", "agent"] as const

export type ResolvedModelSource = (typeof RESOLVED_MODEL_SOURCES)[number]

// The record's effective_model: a resolved-model record whose source also names live model
// events (F12) - a set/cycle by any client, a restore, a fallback hop or its revert - with
// switched_by_operator marking a set/cycle switch omo did not mint itself.
export type EffectiveModelRecord = Omit<ResolvedModelRecord, "source"> & {
}

export const RUNNER_KINDS = ["child-process", "host-session"] as const

export type RunnerKind = (typeof RUNNER_KINDS)[number]

export const SUSPENSION_REASONS = [
  "daemon_unavailable",
  "handoff_parked",
  "host_draining",
  "host_incompatible",
  "idle_evicted",
  "own_host_unreachable",
  // The session that owns the child was resumed, but its reconcile could not revive the child yet;
  // `revival_deferred_reason` names the reconcile's deferral (omo#9498).
  "revival_deferred",
  // The owning session QUIT while the child was parked: it stays "running" on purpose and nothing
  // revives it until that session resumes (senpi#3493).
  "session_quit",
  "store_index_unavailable",
] as const

export type SuspensionReason = (typeof SUSPENSION_REASONS)[number]

export type HostSessionIdentity = {
  readonly socket: string
  readonly routing_id: string
  readonly session_path: string
  readonly instance_id: string
}

export type ResolvedModelRecord = {
  readonly provider?: string
  readonly model_id?: string
  readonly display?: string
  readonly source: ResolvedModelSource
}
