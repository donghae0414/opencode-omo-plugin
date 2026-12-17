// omo packages/senpi-task/src/store/record-blocks-parse.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 어댑터가 쓰는 선언만 옮겼다.
import { RESOLVED_MODEL_SOURCES, type ResolvedModelRecord, type TaskRecord } from "../state"
import type { TaskNotification } from "../state/record-types"
import type { DagTaskOwner } from "../dag/owner"
import { isRecord, readNumber, readOptionalNumber, readOptionalString, readString } from "./scalar-read"

export function parseOptionalSpawnSpec(record: Record<string, unknown>): TaskRecord["spawn_spec"] {
  const value = record["spawn_spec"]
  if (value === undefined) return undefined
  if (!isRecord(value) || value.version !== 1) return undefined
  return { version: 1, cwd: readString(value, "cwd"), prompt: readString(value, "prompt") }
}

export function parseOptionalOwner(record: Record<string, unknown>): DagTaskOwner | undefined {
  const value = record["owner"]
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error("owner is not an object")
  if (readString(value, "kind") !== "dag") throw new Error("owner.kind is not dag")
  const execAttempt = readOptionalNumber(value, "execAttempt")
  return {
    kind: "dag",
    runId: readString(value, "runId") as DagTaskOwner["runId"],
    nodeId: readString(value, "nodeId") as DagTaskOwner["nodeId"],
    fingerprint: readString(value, "fingerprint"),
    ...(execAttempt === undefined ? {} : { execAttempt }),
  }
}

export function parseOptionalResolvedModel(
  record: Record<string, unknown>,
  key: "requested_model" | "resolved_model" = "resolved_model",
): ResolvedModelRecord | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error(`${key} is not an object`)
  return readResolvedModel(value)
}

export function parseNotification(record: Record<string, unknown>): TaskNotification {
  const notification = record["notification"]
  if (!isRecord(notification)) throw new Error("notification is not an object")
  const failedEpoch = readOptionalNumber(notification, "notification_failed_epoch")
  const livenessNotifiedEpoch = readOptionalNumber(notification, "liveness_notified_epoch")
  return {
    run_epoch: readNumber(notification, "run_epoch"),
    notified_epoch: readNumber(notification, "notified_epoch"),
    ...(failedEpoch === undefined ? {} : { notification_failed_epoch: failedEpoch }),
    ...(livenessNotifiedEpoch === undefined ? {} : { liveness_notified_epoch: livenessNotifiedEpoch }),
  }
}

function readResolvedModel(value: Record<string, unknown>): ResolvedModelRecord {
  return { ...readResolvedModelFields(value), source: readResolvedModelSource(value) }
}

function readResolvedModelFields(value: Record<string, unknown>): Omit<ResolvedModelRecord, "source"> {
  const variant = readOptionalString(value, "variant")
  const legacyReasoningEffort = readOptionalString(value, "reasoning_effort")
  const reasoning = readOptionalString(value, "reasoning")
  return {
    provider: readString(value, "provider"),
    model_id: readString(value, "model_id"),
    display: readString(value, "display"),
    ...(variant === undefined ? {} : { variant }),
    ...(legacyReasoningEffort === undefined ? {} : { reasoning_effort: legacyReasoningEffort }),
    ...(reasoning === undefined ? {} : { reasoning }),
  }
}

function readResolvedModelSource(record: Record<string, unknown>): ResolvedModelRecord["source"] {
  const source = readString(record, "source")
  switch (source) {
    case "category":
    case "explicit":
    case "agent":
      return source
    default:
      throw new Error(`resolved_model.source must be ${RESOLVED_MODEL_SOURCES.join(" or ")}`)
  }
}
