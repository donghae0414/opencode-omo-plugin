// omo packages/senpi-task/src/status-line.ts, state/recovery-presentation.ts, lifecycle/deferred-revival-reasons.ts와
// packages/omo-senpi/src/components/task/status-row-format.ts `formatTaskRow`(oh-my-openagent 26b30fd7af)에서 옮겼다.
// `/tasks`, `/task-kill`, sidebar의 task 기록 칸이 같은 줄 문법을 쓴다. 텍스트는 omo와 같다.
// 바꾼 점: 이 플러그인의 task 기록에는 `effective_model`, `fallback_attempts`, `pid`, `revival_deferred_reason`, `failure_kind`가 없다
// (`src/workflow/engine/state/record-types.ts`). 입력은 구조 타입이고 이 필드는 선택이다. 그래서 이 플러그인에서는 언제나 없는 값이다.
import { excerptRendererText, normalizeRendererText, optionalRendererText } from "../memory/worker/renderer-text"

// 한 줄이 spinner, 경과 시간, 터미널 끝과 같이 있어야 한다. 그래서 사람이 읽는 이름의 폭을 여기서 정한다.
const IDENTITY_MAX_WIDTH = 48
const PROGRESS_HEAD_MAX = 60

const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["completed", "error", "cancelled", "interrupted", "lost"])
const PERMANENT_REVIVAL_REASONS: ReadonlySet<string> = new Set([
  "host_incompatible",
  "spawn_spec_unavailable",
  "transcript_unavailable",
  "isolated_not_revivable",
])
const CAUSES: Readonly<Record<string, string>> = {
  daemon_unavailable: "task daemon unavailable",
  own_host_unreachable: "host lost",
  host_incompatible: "host version mismatch",
  revival_deferred: "revival deferred",
  idle_evicted: "evicted while idle",
  handoff_parked: "handed off",
  host_draining: "host draining",
  store_index_unavailable: "task store unavailable",
  session_quit: "session quit",
}

export type StatusModel = {
  readonly provider?: string
  readonly model_id?: string
  readonly variant?: string
  readonly reasoning_effort?: string
  readonly reasoning?: string
  readonly switched_by_operator?: boolean
}

/** 줄이 읽는 task 기록 필드이다. 이 플러그인의 `TaskRecord`가 구조적으로 맞는다. */
export type StatusRecord = {
  readonly task_id: string
  readonly status: string
  readonly name?: string
  readonly description?: string
  readonly task_summary?: string
  readonly category?: string
  readonly agent_type?: string
  readonly model?: string
  readonly resolved_model?: StatusModel
  readonly effective_model?: StatusModel
  readonly fallback_attempts?: readonly unknown[]
  readonly execution_mode: string
  readonly pid?: number
  readonly final_response?: string
  readonly residency_state?: string
  readonly suspension_reason?: string
  readonly revival_deferred_reason?: string
  readonly failure_kind?: string
  readonly error_message?: string
}

// 무엇을 하는 task인지이다. 위임한 일의 요약, 설명, 만든 이름의 순서이다. task id는 아무것도 없을 때만 쓴다.
export function taskIdentityLabel(record: Pick<StatusRecord, "task_id" | "name" | "description" | "task_summary">): string {
  const label =
    optionalRendererText(record.task_summary) ??
    optionalRendererText(record.description) ??
    optionalRendererText(record.name)
  return excerptRendererText(label ?? record.task_id, IDENTITY_MAX_WIDTH)
}

// 누구로 실행하는지이다. 둘 다 있으면 요청한 이름을 먼저 둔다(`agent:<asked>→category:<used>`).
function formatTargetIdentity(record: Pick<StatusRecord, "category" | "agent_type">): string | undefined {
  const category = optionalRendererText(record.category)
  const agentType = optionalRendererText(record.agent_type)
  if (category !== undefined && agentType !== undefined) return `agent:${agentType}→category:${category}`
  if (category !== undefined) return `category:${category}`
  if (agentType !== undefined) return `agent:${agentType}`
  return undefined
}

function formatStatusModel(resolved: StatusModel | undefined): string | undefined {
  if (resolved === undefined) return undefined
  const provider = optionalRendererText(resolved.provider)
  const modelId = optionalRendererText(resolved.model_id)
  if (provider === undefined || modelId === undefined) return undefined
  const effort =
    optionalRendererText(resolved.reasoning) ??
    optionalRendererText(resolved.reasoning_effort) ??
    optionalRendererText(resolved.variant)
  return `${provider}/${modelId}${effort === undefined ? "" : `:${effort}`}`
}

/** task가 실행하는 모델(`<provider>/<model>:<effort>`)이다. 실행 중의 경로, 계획, 모델 문자열의 순서이다. */
export function formatTaskModel(record: Pick<StatusRecord, "effective_model" | "resolved_model" | "model">): string | undefined {
  return (
    formatStatusModel(record.effective_model) ??
    formatStatusModel(record.resolved_model) ??
    (record.model === undefined ? undefined : optionalRendererText(record.model))
  )
}

function formatTargetWithModel(record: StatusRecord): string | undefined {
  const identity = formatTargetIdentity(record)
  const model = formatTaskModel(record)
  const target =
    identity !== undefined
      ? model === undefined
        ? identity
        : `${identity}(${model})`
      : model !== undefined
        ? `model:${model}`
        : undefined
  if (target === undefined) return undefined
  return record.effective_model?.switched_by_operator === true ? `${target} (switched by operator)` : target
}

/** 어디서 실행하는지이다. 경로와 실제 모델, fallback 횟수이다. */
function formatStatusTarget(record: StatusRecord): string | undefined {
  const target = formatTargetWithModel(record)
  if (target === undefined) return undefined
  const count = record.fallback_attempts?.length
  const fallback = count === undefined || count <= 0 ? undefined : `fallback:${count}`
  return [target, fallback].filter((token) => token !== undefined).join(" · ")
}

/** 엔진이 붙잡아 둔(실행하지 않는) 살아 있는 자식의 상태와 까닭이다. 붙잡지 않았으면 없다. */
export function recoveryPresentation(
  record: Pick<StatusRecord, "status" | "residency_state" | "suspension_reason" | "revival_deferred_reason" | "failure_kind" | "error_message">,
): { readonly state: "resuming" | "ending"; readonly cause: string; readonly text: string } | undefined {
  if (TERMINAL_STATUSES.has(record.status)) return undefined
  const expiring =
    record.failure_kind === "suspended_unresumable" ||
    record.error_message?.startsWith("suspended_unresumable:") === true
  if (
    !expiring &&
    record.suspension_reason === undefined &&
    (record.residency_state === undefined || record.residency_state === "resident")
  )
    return undefined
  const reason = record.revival_deferred_reason ?? record.suspension_reason ?? ""
  const state = expiring || PERMANENT_REVIVAL_REASONS.has(reason) ? "ending" : "resuming"
  const cause =
    (record.revival_deferred_reason === undefined
      ? undefined
      : record.suspension_reason === "revival_deferred"
        ? `revival deferred: ${record.revival_deferred_reason}`
        : record.revival_deferred_reason) ??
    (record.suspension_reason === undefined
      ? "parent session restarted"
      : (CAUSES[record.suspension_reason] ?? record.suspension_reason))
  return { state, cause, text: `${state} (${cause})` }
}

function statusLabel(record: StatusRecord): string {
  return recoveryPresentation(record)?.state ?? normalizeRendererText(record.status)
}

function progressHead(record: StatusRecord): string | undefined {
  const normalized = record.final_response === undefined ? undefined : optionalRendererText(record.final_response)
  if (normalized === undefined) return undefined
  return excerptRendererText(normalized, PROGRESS_HEAD_MAX)
}

/** `/tasks`의 한 줄이다: 이름, (id), 경로, mode, status, pid, progress. */
export function formatTaskRow(record: StatusRecord): string {
  const identity = taskIdentityLabel(record)
  const parts = [identity]
  if (identity !== normalizeRendererText(record.task_id)) parts.push(`(${normalizeRendererText(record.task_id)})`)
  parts.push(formatStatusTarget(record) ?? "task")
  parts.push(`mode:${normalizeRendererText(record.execution_mode)}`, `status:${statusLabel(record)}`)
  if (record.pid !== undefined) parts.push(`pid:${record.pid}`)
  const progress = progressHead(record)
  if (progress !== undefined) parts.push(`progress:${progress}`)
  return parts.join(" ")
}
