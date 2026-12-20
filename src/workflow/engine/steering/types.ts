// omo packages/senpi-task/src/steering/types.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import type { ColdRevivalFailureCode } from "../lifecycle/port"
import type { TaskStatus } from "../state"

export type SendDelivery = "steer" | "followUp"

export type SendInput = {
  readonly idOrName: string
  readonly message: string
  readonly callerSessionId?: string
  readonly allScope?: boolean
}

export type SendOutcome =
  | { readonly kind: "unresponsive"; readonly task_id: string; readonly retryable: true; readonly reason: string }
  | { readonly kind: "uncertain"; readonly task_id: string; readonly effect_id: string; readonly reason: string }
  | {
      readonly kind: "failed"
      readonly task_id: string
      readonly effect_id: string
      readonly reason: string
      readonly detail: string
      readonly action: string
    }
  | { readonly kind: ColdRevivalFailureCode; readonly task_id: string; readonly reason: string }
  | {
      readonly kind: "steered"
      readonly task_id: string
      readonly status: TaskStatus
      readonly delivered: SendDelivery
    }
  | { readonly kind: "revived"; readonly task_id: string; readonly run_epoch: number }
  | {
      readonly kind: "delivery_uncertain"
      readonly task_id: string
      readonly run_epoch: number
      readonly reason: string
      readonly suggestion: string
    }
  | { readonly kind: "capacity_deferred"; readonly task_id: string; readonly reason: string }
  | { readonly kind: "queued"; readonly task_id: string; readonly queue_position: number }
  // The child's run is stopped: the message is held in the child and delivered when the run resumes.
  | { readonly kind: "held"; readonly task_id: string; readonly pause_seq: number; readonly entry_id: string }
  | {
      readonly kind: "not_continuable"
      readonly task_id: string
      readonly reason: string
      readonly suggestion: string
      readonly failure_kind?: "usage_limit" | "session_unavailable"
    }
  /** The caller named an earlier run (`expectedRunEpoch`) and the task has moved on; nothing was delivered. */
  | { readonly kind: "stale"; readonly task_id: string; readonly run_epoch: number; readonly reason: string }
  // One-shot agents (see agents/interaction-policy.ts) refuse task_send in EVERY state; message is
  // the registry's sendDenialReminder, surfaced to the caller verbatim.
  | { readonly kind: "one_shot_agent"; readonly task_id: string; readonly agent: string; readonly message: string }
  | { readonly kind: "not_found"; readonly reason: string; readonly suggestion: string }

// The session a tool call acts for. When present, only that session's tasks resolve and an undefined
// session id resolves nothing; the engine's own callers omit it.
export type CallerScope = { readonly sessionId: string | undefined }

export type CancelOptions = {
  // "skip" is a run controller stopping a child it attached: steering sends no abort of its own (the
  // teardown in the same call stops the child), a finished resident is neither released nor counted for
  // undelivered messages, and a child whose connection is recovering is cancelled now, not on reconnect.
  readonly abort?: "request" | "skip"
  // Cancel only the run a handle minted at this epoch names: any other run answers `stale` and
  // nothing is cancelled. task_cancel never sets it.
  readonly expectedRunEpoch?: number
  readonly caller?: CallerScope
}

export type CancelOutcome =
  | {
      readonly kind: "cancelled"
      readonly task_id: string
      readonly previous_status: TaskStatus
      readonly undelivered_messages?: number
    }
  // The child is unreachable right now: the cancel runs on its host before anything else once it is
  // reachable (or the child ends when its connection does not come back), and only then is it cancelled.
  | {
      readonly kind: "cancel_pending"
      readonly task_id: string
      readonly previous_status: TaskStatus
      readonly reason: string
      readonly undelivered_messages?: number
    }
  | { readonly kind: "noop"; readonly task_id: string; readonly status: TaskStatus; readonly reason: string }
  // The task had already finished; cancel released the child it still kept resident (omo#9785).
  | {
      readonly kind: "released"
      readonly task_id: string
      readonly status: TaskStatus
      readonly undelivered_messages?: number
    }
  /** The caller named an earlier run (`expectedRunEpoch`) and the task has moved on; nothing was cancelled. */
  | {
      readonly kind: "stale"
      readonly task_id: string
      readonly status: TaskStatus
      readonly run_epoch: number
      readonly reason: string
    }
  | { readonly kind: "not_found"; readonly reason: string }
