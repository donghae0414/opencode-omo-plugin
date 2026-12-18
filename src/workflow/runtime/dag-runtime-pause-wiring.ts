// omo packages/omo-senpi/src/components/task/dag-runtime-pause-wiring.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
// 바꾼 곳: omo의 `deps.engine`(senpi-task 엔진) 대신 이 플러그인의 run-pause(`engine-run-pause.ts`), admission barrier,
// opencode 어댑터 TaskManager를 받는다. 나머지 본문은 바꾸지 않았다.
import type { DagFileStore, DagManager, DagRecovery, DagRunId, DagRunRecordV1, DagSchedulerOptions, InstalledDagRun } from "../engine/dag/index"
import { reserveWhenFree, type DagRunReservations } from "../engine/dag/run-acquisition"
import type { TaskManager } from "../engine/manager/manager-contract"
import type { TaskPauseMethods } from "../engine/manager/run-pause"
import type { AdmissionBarrier } from "../engine/pause/admission-barrier"
import { createDagRunPauseSource, type DagGuidanceDelivery } from "./dag-run-pause-source"
import type { OwnedScheduler } from "./dag-scheduler-registry"
import { ownedSubtree, type EngineRunPause } from "./engine-run-pause"
import type { ComponentLogger } from "./logger"

/**
 * A user Stop's retirement of one run's scheduler in this runtime. It holds the run's reservation from
 * before retirement until the Stop's pause is written (the caller releases it), so no installation
 * or verb of this process can take the run in between (#15125).
 */
export function createStopRetirement(ports: {
  readonly schedulers: Map<DagRunId, OwnedScheduler>
  readonly reservations: DagRunReservations
  readonly stoppedAdmissions: Set<DagRunId>
}) {
  const { schedulers } = ports
  return async (runId: DagRunId): Promise<() => void> => {
    const reservation = await reserveWhenFree(ports.reservations, runId, "stop")
    try {
      ports.stoppedAdmissions.add(runId)
      const owned = schedulers.get(runId)
      if (owned !== undefined) {
        await owned.scheduler.suspend()
        await Promise.allSettled([owned.running])
        if (schedulers.get(runId) === owned) schedulers.delete(runId)
      }
    } catch (error) {
      reservation.release()
      throw error
    }
    return reservation.release
  }
}

/** The runtime's ports for the user Stop / Resume run-pause source (`dag-run-pause-source.ts`). */
export function registerDagPauseSource(ports: {
  readonly deps: {
    readonly runPause: EngineRunPause
    readonly barrier: AdmissionBarrier
    readonly manager: Pick<TaskManager, "list"> & Pick<TaskPauseMethods, "holdTaskInput">
    readonly pausedGuidance?: DagGuidanceDelivery
    readonly logger: ComponentLogger
  }
  readonly coreManager: DagManager
  readonly store: DagFileStore
  readonly schedulerOptions: Omit<DagSchedulerOptions, "initialRecord">
  readonly schedulers: Map<DagRunId, OwnedScheduler>
  readonly reservations: DagRunReservations
  readonly stoppedAdmissions: Set<DagRunId>
  readonly recovery: DagRecovery
  clearAdmissionLatch(runId: DagRunId): void
  adoptInstalled(installed: InstalledDagRun): void
  cancelRun(runId: DagRunId, parentSessionId: string, reason?: string): Promise<unknown>
}): () => void {
  const { deps, coreManager } = ports
  return deps.runPause.register(
    createDagRunPauseSource({
      barrier: deps.barrier,
      records: (parent) => {
        const subtree = ownedSubtree(
          deps.manager.list({ scope: "all" }).map((entry) => entry.record),
          parent,
        )
        const sessions = new Set([
          parent,
          ...subtree.flatMap((record) => (record.child_session_id === undefined ? [] : [record.child_session_id])),
        ])
        return [...sessions].flatMap((session) =>
          coreManager.list(session).map((run) => coreManager.record(run.runId, session)),
        )
      },
      options: (record) => ({ ...ports.schedulerOptions, initialRecord: record }),
      retire: createStopRetirement(ports),
      prepareResume: (runId) => ports.clearAdmissionLatch(runId),
      warn: (message, fields) => deps.logger.warn(message, fields),
      reserve: async (runId) => (await reserveWhenFree(ports.reservations, runId, "guidance dispatch")).release,
      recovery: ports.recovery,
      adopt: ports.adoptInstalled,
      cancel: async (runId) => {
        const record = ports.store.readCheckpoint<DagRunRecordV1>(runId)
        if (record !== null) await ports.cancelRun(runId, record.parentSessionId, "run_cancelled")
      },
      deliverGuidance:
        deps.pausedGuidance ??
        (async (taskId, input) => {
          const held = await deps.manager.holdTaskInput(taskId, input)
          if (held.kind === "input_id_conflict")
            throw new Error(`guidance ${input.inputId} conflicts with held revision ${held.heldRevision}`)
          return held.kind === "held" ? { entryId: held.entryId } : {}
        }),
    }),
  )
}
