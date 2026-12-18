// omo packages/senpi-task/src/manager/paused-restore.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 그 테스트가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 인터페이스 멤버는 옮기지 않았다.
import type { RespawnFailureCode } from "../lifecycle/port"
import type { RunPauseOwner } from "../pause/ports"
import type { TaskRecord } from "../state"

export class PausedChildLostError extends Error {
  readonly code = "paused_child_lost"
  constructor(
    readonly taskId: string,
    reason: string,
  ) {
    super(`paused child ${taskId} cannot be restored: ${reason}`)
  }
}

export class PausedChildOwnedElsewhereError extends Error {
  readonly code = "paused_child_owned_elsewhere"
  constructor(
    readonly taskId: string,
    readonly ownerPid: number,
  ) {
    super(`paused child ${taskId} is still held by live host ${ownerPid}; it is never run on two hosts`)
  }
}

export class PausedChildRespawnError extends Error {
  constructor(
    taskId: string,
    readonly code: RespawnFailureCode,
    reason: string,
  ) {
    super(`paused child ${taskId} restore failed (${code}): ${reason}`)
  }
}

export function savedRunOwner(record: TaskRecord): RunPauseOwner | undefined {
  const saved = record.run_pause
  return saved === undefined
    ? undefined
    : { parentSessionId: saved.parent_session_id, parentPauseSeq: saved.parent_pause_seq, runRef: saved.run_ref }
}
