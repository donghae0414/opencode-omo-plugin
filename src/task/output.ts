// omo packages/senpi-task/src/tools/output/{output,render,snapshot,types}.ts와 renderers.ts의 `taskOutputModelText`
// (oh-my-openagent 26b30fd7af)에서 옮겼다. 모델이 읽는 결과 문장, tail 60줄, 30,000자 상한과 생략 표시는 원문 그대로이다.
// 수정:
// - 자식 기록(transcript)은 omo의 event log나 senpi 세션 JSONL 대신 자식 opencode 세션의 메시지(`ctx.session.context`)에서 읽는다.
//   그래서 출처(`source`)는 `session`이다. assistant 메시지의 text part가 assistant 줄, 끝난 tool part가 tool 줄이다.
// - 이 어댑터의 자식에는 pid, lease, isolation, host liveness, awaiting input, 실행 통계가 없다. 그 줄과 필드는 없다.
// - `lost` 설명은 세션 디렉터리 대신 자식 세션 id를 가리킨다(opencode 세션은 파일 디렉터리가 아니다).
// - `task` 자식은 opencode가 끝날 때 부모를 깨운다(오너 결정 Q2, 기록의 `notify_on_terminal`은 false). 그래서 no_progress의
//   "알림이 올 것인가"는 workflow 노드가 아닌 자식이 아직 끝나지 않았는가로 판정한다.
import { createHash } from "node:crypto"
import stripAnsi from "strip-ansi"
import type { TaskRecord } from "../workflow/engine/state"
import { resolveTask } from "../workflow/engine/steering/scope-resolver"
import type { OpencodeTaskManager } from "../workflow/adapter/types"
import { Type, type ParamsValue } from "../workflow/tool/dag-tool-params"

export const TASK_OUTPUT_TOOL_NAME = "task_output"

const params = Type.Object({
  task_id: Type.Optional(
    Type.String({
      description:
        "Task id (st_...) of the child to read. Pass task_id or name; when both are given, task_id wins and name is ignored.",
    }),
  ),
  name: Type.Optional(Type.String({ description: "Canonical task name; required if task_id is omitted." })),
  mode: Type.Optional(
    Type.Union([Type.Literal("status"), Type.Literal("tail"), Type.Literal("full")], {
      description:
        "status (default) = record snapshot + final result; tail = last lines of the transcript; full = whole transcript.",
    }),
  ),
  tail_lines: Type.Optional(Type.Integer({ minimum: 1, description: "Lines to keep in tail mode. Defaults to 60." })),
})

export const TaskOutputParams = params.schema
export type TaskOutputInput = ParamsValue<typeof params>

export const TASK_OUTPUT_DESCRIPTION = [
  "Read one child task, keyed by task_id or name. task_output always returns immediately: mode='status' (default) returns one record snapshot per observed progress state, then a short no_progress result until the task changes.",
  "mode='tail' returns the last tail_lines of the recorded transcript, cut to the same 30,000-character cap as full; mode='full' returns the whole transcript (capped, with a head/tail elision marker). These explicit transcript modes do not consume the status peek. Completion notifications already include the final result.",
  "READ-ONLY: this never revives, steers, or otherwise touches the child. A lost task returns a status view with a lost explanation and pid/session-dir breadcrumbs.",
  "Only the current session's children are visible.",
].join(" ")

const DEFAULT_TAIL_LINES = 60
const MAX_STATUS_READS = 1024
const BLOCKING_REMOVED_GUIDANCE = 'blocking removed - completion arrives as a notification; use mode:"tail" to peek.'
const LOST_EXPLANATION =
  "The task was marked lost: its process disappeared before a terminal result was recorded (crash, host restart, or an evicted resident child). Inspect the child session below; no result was captured."

export const TRANSCRIPT_MAX_CHARS = 30000
const EMPTY_NOTICE = "(no transcript recorded for this task)"

export type TranscriptEntry =
  | { readonly kind: "assistant"; readonly text: string }
  | { readonly kind: "tool"; readonly tool: string; readonly is_error: boolean }
  | { readonly kind: "error"; readonly message: string }

export type TranscriptSource = "session" | "none"

/** 자식 세션의 기록을 읽는다. 세션이 없으면(아직 시작하지 않았거나 지웠으면) 빈 배열이다. */
export type TranscriptReader = (sessionID: string) => Promise<readonly TranscriptEntry[]>

export type TaskSnapshot = {
  readonly task_id: string
  readonly name?: string
  readonly description?: string
  readonly task_summary?: string
  readonly status: TaskRecord["status"]
  readonly residency_state: TaskRecord["residency_state"]
  readonly execution_mode: string
  readonly model: string
  readonly resolved_model?: TaskRecord["resolved_model"]
  readonly agent_type?: string
  readonly category?: string
  readonly parent_session_id: string
  readonly root_session_id: string
  readonly age_ms: number
  readonly child_session_id?: string
  readonly final_response?: string
  readonly error_message?: string
  readonly lost?: { readonly explanation: string; readonly child_session_id?: string }
}

export type TaskOutputDetails =
  | { readonly kind: "status"; readonly snapshot: TaskSnapshot }
  | { readonly kind: "no_progress"; readonly task_id: string; readonly status: TaskRecord["status"]; readonly reason: string }
  | {
    readonly kind: "transcript"
    readonly mode: "tail" | "full"
    readonly source: TranscriptSource
    readonly transcript: string
    readonly truncated: boolean
    readonly snapshot: TaskSnapshot
  }
  | { readonly kind: "not_found"; readonly reason: string; readonly known_tasks: readonly string[] }
  | { readonly kind: "invalid_arguments"; readonly reason: string }

export type TaskOutputResult = { readonly text: string; readonly details: TaskOutputDetails }

export type TaskOutputDeps = {
  readonly manager: Pick<OpencodeTaskManager, "list" | "get">
  readonly lookup: Parameters<typeof resolveTask>[0]
  readonly readTranscript: TranscriptReader
  readonly now?: () => number
}

const result = (text: string, details: TaskOutputDetails): TaskOutputResult => ({ text, details })
const invalidArguments = (reason: string) => result(reason, { kind: "invalid_arguments", reason })

export async function runTaskOutput(deps: TaskOutputDeps, params: TaskOutputInput, callerSessionId: string,
  statusReads?: Map<string, string>): Promise<TaskOutputResult> {
  if (hasLegacyBlockingParam(params)) return invalidArguments(BLOCKING_REMOVED_GUIDANCE)
  const idOrName = params.task_id ?? params.name
  if (idOrName === undefined) return invalidArguments("Provide task_id or name to identify the child task.")

  const record = resolveTask(deps.lookup, idOrName, { sessionId: callerSessionId })
  if (record === undefined) return notFound(deps, callerSessionId, idOrName)

  const mode = params.mode ?? "status"
  if (statusReads !== undefined && mode === "status") {
    const key = JSON.stringify([callerSessionId, record.task_id])
    const fingerprint = JSON.stringify([
      record.status, record.residency_state, record.updated_at, record.notification.run_epoch, record.child_session_id ?? null,
      digestField(record.final_response), digestField(record.error_message),
    ])
    if (statusReads.get(key) === fingerprint) return noProgress(record)
    rememberStatusRead(statusReads, key, fingerprint)
  }

  const snapshot = buildTaskSnapshot(record, (deps.now ?? Date.now)())
  if (mode === "status" || record.status === "lost") return result(statusText(snapshot), { kind: "status", snapshot })
  const entries = record.child_session_id === undefined ? [] : await deps.readTranscript(record.child_session_id)
  const source: TranscriptSource = record.child_session_id === undefined ? "none" : "session"
  const rendered = renderTranscript(entries, { mode, tailLines: params.tail_lines ?? DEFAULT_TAIL_LINES })
  return result(`${record.task_id} [${record.status}] transcript via ${source}:\n${rendered.text}`, {
    kind: "transcript", mode, source, transcript: rendered.text, truncated: rendered.truncated, snapshot,
  })
}

function rememberStatusRead(statusReads: Map<string, string>, key: string, fingerprint: string): void {
  statusReads.delete(key)
  statusReads.set(key, fingerprint)
  if (statusReads.size <= MAX_STATUS_READS) return
  const oldestKey = statusReads.keys().next().value
  if (oldestKey !== undefined) statusReads.delete(oldestKey)
}

/** omo `createTaskOutputTool`의 `forgetSession`이다. 부른 세션이 `sessionID`인 상태 읽기 기록을 지운다. */
export function forgetStatusReads(statusReads: Map<string, string>, sessionID: string): void {
  for (const key of statusReads.keys()) {
    const parsed: unknown = JSON.parse(key)
    if (Array.isArray(parsed) && parsed[0] === sessionID) statusReads.delete(key)
  }
}

function hasLegacyBlockingParam(params: object): boolean {
  return Reflect.get(params, "block") !== undefined || Reflect.get(params, "timeout_ms") !== undefined
}

function digestField(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex")
}

function notFound(deps: TaskOutputDeps, callerSessionId: string, idOrName: string): TaskOutputResult {
  const known = deps.manager.list({ scope: "parent-session", session_id: callerSessionId })
    .map((entry) => entry.record.name ?? entry.record.task_id)
  const listText = known.length > 0 ? ` Known tasks in this session: ${known.join(", ")}.` : ""
  const reason = `No task '${idOrName}' in this session.`
  return result(`${reason}${listText}`, { kind: "not_found", reason, known_tasks: known })
}

function noProgress(record: TaskRecord): TaskOutputResult {
  const notificationPending = record.owner === undefined && (record.status === "pending" || record.status === "running")
  const reason = !notificationPending
    ? `Task ${record.task_id} is ${record.status}. It will not send a completion notification; use mode:"tail" only for explicit transcript diagnosis.`
    : `Task ${record.task_id} has not changed since the last status read. Await its completion notification; use mode:"tail" only for explicit transcript diagnosis.`
  return result(reason, { kind: "no_progress", task_id: record.task_id, status: record.status, reason })
}

export function buildTaskSnapshot(record: TaskRecord, now: number): TaskSnapshot {
  const created = Date.parse(record.created_at)
  return {
    task_id: record.task_id,
    status: record.status,
    residency_state: record.residency_state,
    execution_mode: record.execution_mode,
    model: record.model,
    ...(record.resolved_model !== undefined ? { resolved_model: record.resolved_model } : {}),
    parent_session_id: record.parent_session_id,
    root_session_id: record.root_session_id,
    age_ms: Number.isNaN(created) ? 0 : Math.max(0, now - created),
    ...(record.name !== undefined ? { name: record.name } : {}),
    ...(record.description !== undefined ? { description: record.description } : {}),
    ...(record.task_summary !== undefined ? { task_summary: record.task_summary } : {}),
    ...(record.agent_type !== undefined ? { agent_type: record.agent_type } : {}),
    ...(record.category !== undefined ? { category: record.category } : {}),
    ...(record.child_session_id !== undefined ? { child_session_id: record.child_session_id } : {}),
    ...(record.final_response !== undefined ? { final_response: record.final_response } : {}),
    ...(record.error_message !== undefined ? { error_message: record.error_message } : {}),
    ...(record.status === "lost"
      ? { lost: { explanation: LOST_EXPLANATION, ...(record.child_session_id === undefined ? {} : { child_session_id: record.child_session_id }) } }
      : {}),
  }
}

function statusText(snapshot: TaskSnapshot): string {
  const parts = [`${snapshot.task_id} [${snapshot.status}] ${taskOutputModelText(snapshot)}`]
  if (snapshot.lost !== undefined) {
    parts.push(snapshot.lost.explanation)
    if (snapshot.lost.child_session_id !== undefined) parts.push(`session ${snapshot.lost.child_session_id}`)
  }
  if (snapshot.error_message !== undefined) parts.push(`error: ${snapshot.error_message}`)
  if (snapshot.final_response !== undefined) parts.push(snapshot.final_response)
  return parts.join("\n")
}

/** omo renderer-text.ts `normalizeRendererText`이다. */
function normalizeRendererText(value: string): string {
  return stripAnsi(value).trim().replace(/\s+/gu, " ")
}

function nonEmpty(value: string | undefined): string | undefined {
  const normalized = value === undefined ? undefined : normalizeRendererText(value)
  return normalized !== undefined && normalized.length > 0 ? normalized : undefined
}

/** omo output/renderers.ts `taskOutputModelText`에서 이 어댑터의 기록에 있는 모델 필드만 쓴다. */
function taskOutputModelText(snapshot: TaskSnapshot): string {
  return `model ${nonEmpty(snapshot.resolved_model?.display) ?? normalizeRendererText(snapshot.model)}`
}

// Render transcript entries to text, then apply tail-line and character-cap trimming. `truncated` is
// true when either the tail cut lines or the char cap elided content, so task_output can flag it.
export function renderTranscript(entries: readonly TranscriptEntry[], options: { readonly mode: "tail" | "full"; readonly tailLines: number }):
  { readonly text: string; readonly truncated: boolean } {
  if (entries.length === 0) return { text: EMPTY_NOTICE, truncated: false }
  const lines = entries.flatMap(renderEntry)
  const tail = options.mode === "tail" ? takeTail(lines, options.tailLines) : { lines, cut: false }
  const capped = capText(tail.lines.join("\n"))
  return { text: capped.text, truncated: tail.cut || capped.elided }
}

function renderEntry(entry: TranscriptEntry): readonly string[] {
  if (entry.kind === "assistant") return [`assistant: ${entry.text}`]
  if (entry.kind === "error") return [`error: ${entry.message}`]
  const marker = entry.is_error ? "tool[error]" : "tool"
  return [`${marker}: ${entry.tool}`]
}

function takeTail(lines: readonly string[], tailLines: number): { readonly lines: readonly string[]; readonly cut: boolean } {
  if (tailLines <= 0 || lines.length <= tailLines) return { lines, cut: lines.length > tailLines }
  return { lines: lines.slice(lines.length - tailLines), cut: true }
}

function capText(text: string): { readonly text: string; readonly elided: boolean } {
  if (text.length <= TRANSCRIPT_MAX_CHARS) return { text, elided: false }
  const marker = (elided: number): string => `\n...[elided ${elided} chars]...\n`
  const budget = TRANSCRIPT_MAX_CHARS - marker(text.length).length
  const headLen = Math.floor(budget / 2)
  const tailLen = budget - headLen
  const elidedCount = text.length - headLen - tailLen
  return { text: `${text.slice(0, headLen)}${marker(elidedCount)}${text.slice(text.length - tailLen)}`, elided: true }
}
