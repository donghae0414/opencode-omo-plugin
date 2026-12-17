// omo packages/omo-senpi/src/components/task/dag-paused-cancel.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
import { cancelPausedDagNode } from "../engine/dag/paused-controls"
import { DagNodeControlError } from "../engine/dag/node-control-context"
import type { DagSchedulerOptions } from "../engine/dag/scheduler"
import type { DagNodeId, DagRunId } from "../engine/dag/types"
import { isTerminalRecord } from "../engine/manager/manager-helpers"
import type { TaskManager } from "../engine/manager/manager-contract"

export type PausedNodeHoldPort = {
  closeHold(taskId: string, cause: "node_cancelled" | "run_cancelled"): Promise<void>
}

type ChildLookup = Pick<TaskManager, "get" | "getResidentHandle">

/**
 * A cancelled child's session is gone, and its inherited hold with it: closure is proven by the
 * child having ended (terminal record, no live handle), never assumed. A child still alive refuses.
 */
export function endedChildClosure(manager: ChildLookup): PausedNodeHoldPort {
  return {
    async closeHold(taskId) {
      const record = manager.get(taskId)
      if (record === undefined) return
      if (!isTerminalRecord(record) || manager.getResidentHandle(taskId) !== undefined) {
        throw new Error(`task ${taskId} has not ended, so its run hold is still in place`)
      }
    },
  }
}

export function createPausedNodeCancel(
  options: (runId: DagRunId) => DagSchedulerOptions,
  holds: PausedNodeHoldPort | undefined,
): (runId: DagRunId, nodeId: string) => Promise<void> {
  return async (runId, nodeId) => {
    const context = options(runId)
    if (holds === undefined)
      throw new DagNodeControlError({
        code: "node_not_continuable",
        message: "The engine's inherited-hold close port is not configured.",
        runId,
      })
    await cancelPausedDagNode(context, runId, nodeId as DagNodeId, holds)
  }
}
