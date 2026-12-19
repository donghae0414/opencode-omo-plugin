// omo packages/senpi-task/src/manager/types.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import type { TaskRoute } from "./task-route"
import type { IsolationStartedDetails } from "../isolation"
import type { EffectiveModelRecord, ResolvedModelRecord, TaskRecord, TaskStartFailureKind, TaskStartFailureReason } from "../state"
import type { ExecutionMode } from "./execution-mode"
import type { ResumeCredential } from "../pause/admission-barrier"
import type { HeldStart } from "./start-admission"
export type { ExecutionMode } from "./execution-mode"
export type { OwnerResumeFence, OwnerResumeVerdict } from "./owner-resume"
export type { TaskManager } from "./manager-contract"

export type ManagerStartSpec = {
  readonly resumeCredential?: ResumeCredential
  readonly prompt: string
  readonly task_summary?: string
  readonly parent_session_id: string
  readonly root_session_id?: string
  readonly depth: number
  readonly category?: string
  readonly subagent_type?: string
  readonly execution_mode?: ExecutionMode
  readonly model?: string
  readonly name?: string
  readonly description?: string
  readonly run_in_background?: boolean
}

export type PlanResolutionError = {
  readonly code: "unknown_target" | "model_unavailable" | "category_disabled" | "invalid_target"
  readonly message: string
  readonly availableAgents?: readonly string[]
  readonly availableCategories?: readonly string[]
}

export type StartResult =
  | HeldStart
  | {
      readonly kind: "started"
      readonly task_id: string
      // Emitted by the manager; optional for existing host implementations of TaskManager.
      readonly run_epoch?: number
      readonly status: "running" | "pending"
      readonly name: string
      readonly resolved_model?: ResolvedModelRecord
      // The resolved route at start (omo#10378): provider, model, effort and gateway.
      readonly route?: TaskRoute
      // The model the child ACTUALLY started on, read from the child itself (never the plan) -
      // absent for a queued start that has not launched yet (#9722).
      readonly effective_model?: EffectiveModelRecord
      readonly queue_position?: number
      // The task host has not admitted the child yet; its start outcome arrives on the record (#10042).
      // run_epoch and resolved_model are then the plan's: a start-time fallback may still move both.
      readonly starting?: true
      readonly name_warning?: string
      // Where an isolated child is working. The merge outcome is NOT here: it does not exist yet.
      readonly isolation?: IsolationStartedDetails
    }
  | {
      readonly kind: "depth_denied"
      readonly reason: string
      readonly child_depth: number
      readonly max_depth: number
    }
  | { readonly kind: "plan_unresolved"; readonly error: PlanResolutionError }
  | {
      readonly kind: "start_failed"
      readonly task_id: string
      readonly name: string
      readonly category?: string
      readonly subagent_type?: string
      readonly execution_mode: ExecutionMode
      readonly model: string
      readonly resolved_model?: ResolvedModelRecord
      readonly run_in_background: boolean
      readonly error_message: string
      // The runner's typed failure kind (RunnerFailure["kind"]) when the runner rejected the start,
      // or `isolation_unavailable` when the child's copy-on-write clone could not be created.
      // so a caller can classify the refusal without parsing the sanitized message.
      readonly failure_kind?: TaskStartFailureKind | "isolation_unavailable"
      readonly failure_reason?: TaskStartFailureReason
    }
  | ResidencyDenied

// A resident child named by a residency rejection: enough for the caller to tell whether the cap
// is held by live work (wait for it) or by nothing that could ever free a slot (give up).
export type ResidentSummary = {
  readonly task_id: string
}

// #8396: a residency denial states WHY admission failed so the caller can decide whether waiting
// helps. `residents` = the session's resident children occupy the cap; every one of them frees its
// slot on settlement, eviction, or when its pending sends drain, so a caller parks and re-probes
// after `TaskManager.residencyChanged(parentSessionId)`. A denial that names NO resident can never
// be helped by waiting. `lease` = the per-session admission lease was contended or displaced; the
// lease acquisition itself is a bounded wait, so the caller simply probes again.
export type ResidencyDenied =
  | {
      readonly kind: "residency_denied"
      readonly reason: string
      readonly cause: "residents"
      readonly max_children?: number | "unlimited"
      readonly residents: readonly ResidentSummary[]
    }
  | { readonly kind: "residency_denied"; readonly reason: string; readonly cause: "lease" }

export type ForgetOptions =
  { readonly path: "park" | "evict" } | { readonly path: "end"; readonly reason?: "target_gone" }

export type ListScope = { readonly scope: "parent-session"; readonly session_id: string } | { readonly scope: "all" }

export type ListedTask = {
  readonly record: TaskRecord
  readonly queue_position?: number
}
