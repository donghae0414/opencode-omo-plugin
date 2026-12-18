// omo packages/senpi-task/src/store/record-parse.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 어댑터가 쓰는 선언만 옮겼다.
import { RESIDENCY_STATES, TASK_STATUSES, type TaskRecord } from "../state"
import { parseTaskId } from "../state/id"
import { parseNotification, parseOptionalOwner, parseOptionalResolvedModel, parseOptionalSpawnSpec } from "./record-blocks-parse"
import { readOptionalTaskStartFailureKind, readOptionalTaskStartFailureReason } from "./start-failure-parse"
import { parseRunStats } from "./run-stats-parse"
import { parseOptionalHostClaim } from "./host-claim-parse"
import { parseOptionalRunPause } from "./run-pause-parse"
import { isRecord, readNumber, readOptionalBoolean, readOptionalNumber, readOptionalString, readString } from "./scalar-read"

const TERMINAL_STATUSES = new Set(["completed", "error", "cancelled", "interrupted", "lost"])

export function parseTaskRecord(value: unknown, path: string): TaskRecord {
  if (!isRecord(value)) throw new Error(`JSON record at ${path} is not an object`)

  const status = readTaskStatus(value)
  const updatedAt = readString(value, "updated_at")
  const name = readOptionalString(value, "name")
  const taskSummary = readOptionalString(value, "task_summary")
  const description = readOptionalString(value, "description")
  const agentType = readOptionalString(value, "agent_type")
  const category = readOptionalString(value, "category")
  const hostPid = readOptionalNumber(value, "host_pid")
  const hostClaim = parseOptionalHostClaim(value)
  const childSessionId = readOptionalString(value, "child_session_id")
  const finalResponse = readOptionalString(value, "final_response")
  const errorMessage = readOptionalString(value, "error_message")
  const startedAt = readOptionalString(value, "started_at")
  const terminalAt = readOptionalString(value, "terminal_at")
  // Legacy records predate the field: they never asked for a terminal notification, so false.
  const notifyOnTerminal = readOptionalBoolean(value, "notify_on_terminal") ?? false
  const resolvedModel = parseOptionalResolvedModel(value, "resolved_model")
  const spawnSpec = parseOptionalSpawnSpec(value)
  const owner = parseOptionalOwner(value)
  const runStats = value["run_stats"] === undefined ? undefined : parseRunStats(value["run_stats"])
  const resumedRunEpoch = readOptionalNumber(value, "resumed_run_epoch")
  const runStartEpoch = readOptionalNumber(value, "run_start_epoch")
  const failureKind = readOptionalTaskStartFailureKind(value)
  // An unknown cause (a newer build's) is dropped: the record still parses and the interrupt stays silent.
  const failureReason = readOptionalTaskStartFailureReason(value)
  const runPause = parseOptionalRunPause(value)

  return {
    task_id: parseTaskId(readString(value, "task_id")),
    status,
    residency_state: readResidencyState(value),
    parent_session_id: readString(value, "parent_session_id"),
    root_session_id: readString(value, "root_session_id"),
    depth: readNumber(value, "depth"),
    execution_mode: readString(value, "execution_mode"),
    model: readString(value, "model"),
    notify_on_terminal: notifyOnTerminal,
    created_at: readString(value, "created_at"),
    updated_at: updatedAt,
    notification: parseNotification(value),
    ...(startedAt === undefined ? {} : { started_at: startedAt }),
    ...(terminalAt === undefined && !TERMINAL_STATUSES.has(status) ? {} : { terminal_at: terminalAt ?? updatedAt }),
    ...(name === undefined ? {} : { name }),
    ...(taskSummary === undefined ? {} : { task_summary: taskSummary }),
    ...(description === undefined ? {} : { description }),
    ...(agentType === undefined ? {} : { agent_type: agentType }),
    ...(category === undefined ? {} : { category }),
    ...(resolvedModel === undefined ? {} : { resolved_model: resolvedModel }),
    ...(spawnSpec === undefined ? {} : { spawn_spec: spawnSpec }),
    ...(owner === undefined ? {} : { owner }),
    ...(hostPid === undefined ? {} : { host_pid: hostPid }),
    ...(hostClaim === undefined ? {} : { host_claim: hostClaim }),
    ...(childSessionId === undefined ? {} : { child_session_id: childSessionId }),
    ...(finalResponse === undefined ? {} : { final_response: finalResponse }),
    ...(errorMessage === undefined ? {} : { error_message: errorMessage }),
    ...(failureKind === undefined ? {} : { failure_kind: failureKind }),
    ...(failureReason === undefined ? {} : { failure_reason: failureReason }),
    ...(runStats === undefined ? {} : { run_stats: runStats }),
    ...(resumedRunEpoch === undefined ? {} : { resumed_run_epoch: resumedRunEpoch }),
    ...(runStartEpoch === undefined ? {} : { run_start_epoch: runStartEpoch }),
    ...(runPause === undefined ? {} : { run_pause: runPause }),
  }
}

function readTaskStatus(record: Record<string, unknown>): TaskRecord["status"] {
  const status = readString(record, "status")
  // A paused task is stored as `running` + `paused: true` so an R0 reader still loads it.
  if (status === "running" && record["paused"] === true) return "paused"
  switch (status) {
    case "pending":
    case "running":
    case "paused":
    case "completed":
    case "error":
    case "cancelled":
    case "interrupted":
    case "lost":
      return status
    default:
      throw new Error(`Invalid task status [REDACTED]; expected one of ${TASK_STATUSES.join(", ")}`)
  }
}

function readResidencyState(record: Record<string, unknown>): TaskRecord["residency_state"] {
  const residencyState = readString(record, "residency_state")
  switch (residencyState) {
    case "resident":
    case "evicted":
    case "disposed":
    case "persisted_only":
    case "rpc_detached":
      return residencyState
    default:
      throw new Error(`Invalid residency state [REDACTED]; expected one of ${RESIDENCY_STATES.join(", ")}`)
  }
}
