// omo packages/omo-senpi/src/components/task/dag-runtime-controls.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
import type { DagManager, DagRunRecordV1 } from "../engine/dag/manager"
import type { DagNodeId, DagRunId, DagRunSnapshot } from "../engine/dag/types"
import type { DagDefinition } from "../engine/dag/index"
import {
  reenterDagRun,
  type DagNodeSendResult,
  type DagRunReentry,
  type DagScheduler,
  type DagSchedulerOptions,
} from "../engine/dag/scheduler"
import { retryDagNodes } from "../engine/dag/node-retry"
import { sendToDagNode } from "../engine/dag/node-send"
import { applyPausedDagGuidance, type PausedDagGuideCommand } from "../engine/dag/paused-controls"
import {
  acquireReentryLease,
  foreignHolderOf,
  observeRunOwners,
  refuseUnheldActiveNodes,
  runBusy,
} from "../engine/dag/node-control-context"
import type { DagRunReservation, DagRunReservations } from "../engine/dag/run-acquisition"
import { createPausedNodeCancel, type PausedNodeHoldPort } from "./dag-paused-cancel"

type OwnedScheduler = { readonly scheduler: DagScheduler; running?: Promise<DagRunRecordV1> }

/**
 * The model-driven verbs (retry, send, amend, guide) and the user's node cancel. Each holds the run's in-process reservation for
 * its whole operation, so it never overlaps a recovery installation, another verb or a cancel of this
 * process; a run already reserved refuses with the retryable `run_busy` naming the operation in
 * flight (#15125). A verb on a run this host does not hold calls the engine verb with options and
 * builds no scheduler; only a held run's own scheduler serves a verb.
 */
export function createDagRuntimeControls(ports: {
  readonly coreManager: DagManager
  readonly schedulerOptions: Omit<DagSchedulerOptions, "initialRecord">
  readonly schedulers: Map<DagRunId, OwnedScheduler>
  readonly reservations: DagRunReservations
  holdsRun(runId: DagRunId): boolean
  clearAdmissionLatch(runId: DagRunId): void
  adoptReentry(runId: DagRunId, reentry: DagRunReentry): void
  readonly closure?: PausedNodeHoldPort
}) {
  const { coreManager, schedulerOptions, schedulers, clearAdmissionLatch, adoptReentry } = ports

  const reserved = async <T>(
    runId: DagRunId,
    operation: string,
    verb: (reservation: DagRunReservation) => Promise<T> | T,
  ) => {
    const reservation = ports.reservations.reserve(runId, operation)
    if (reservation === undefined) throw runBusy(runId, ports.reservations.inFlight(runId) ?? operation)
    try {
      // The holder rule judges a node child's owner by its start too: read it before the verb decides
      // (only when there is one to read, so the common path adds no scheduling turn).
      const observing = observeRunOwners(schedulerOptions, runId)
      if (observing !== undefined) await observing
      return await verb(reservation)
    } finally {
      reservation.release()
    }
  }

  const retry = (sessionId: string, runId: DagRunId, nodeIds?: readonly string[], options?: { readonly prompt?: string }) =>
    reserved(runId, "retry", (reservation): DagRunSnapshot => {
      const record = coreManager.record(runId, sessionId)
      // Node ids arrive as untrusted tool JSON; the engine's branded id is a compile-time tag over the
      // same string, and the engine itself rejects an id no node carries.
      const targets = nodeIds as readonly DagNodeId[] | undefined
      const verbOptions = { ...schedulerOptions, initialRecord: record, reservation }
      if (record.pause?.reason !== "user_stop") clearAdmissionLatch(runId)
      const reentry = retryDagNodes(
        verbOptions,
        runId,
        targets,
        options?.prompt === undefined ? undefined : { prompt: options.prompt },
      )
      if (record.pause?.reason !== "user_stop" && reentry.record.pause?.reason !== "user_stop")
        adoptReentry(runId, reentry)
      return coreManager.snapshot(runId, sessionId)
    })

  const send = (sessionId: string, runId: DagRunId, nodeId: string, message: string): Promise<DagNodeSendResult> =>
    reserved(runId, "send", (reservation) => {
      // One path per run state: a run this host's scheduler is running goes through that scheduler; a
      // settled run goes through the one decision and fold below, even while its scheduler is still
      // registered (the registry drops the entry only after the scheduler idles) (#15125).
      const record = coreManager.record(runId, sessionId)
      const held = ports.holdsRun(runId) && record.status === "running" ? schedulers.get(runId) : undefined
      if (held !== undefined) return held.scheduler.sendToNode(runId, nodeId as DagNodeId, message)
      return sendToDagNode(
        { ...schedulerOptions, initialRecord: record, reservation, reservations: ports.reservations },
        runId,
        nodeId as DagNodeId,
        message,
      )
    })

  const amend = (sessionId: string, runId: DagRunId, definition: DagDefinition) =>
    reserved(runId, "amend", async (reservation): Promise<DagRunSnapshot> => {
      const current = coreManager.record(runId, sessionId)
      refuseUnheldActiveNodes(current)
      // An amend that re-enters the run owns it (lease and reservation) before the amendment is written.
      const options = { ...schedulerOptions, initialRecord: current, reservation }
      const { abandon } =
        current.pause?.reason === "user_stop" ? { abandon: () => undefined } : acquireReentryLease(options, runId)
      try {
        const holder = foreignHolderOf(options)
        const amended = await coreManager.amend({ runId, definition, parentSessionId: sessionId, holder })
        clearAdmissionLatch(runId)
        schedulers.delete(runId)
        if (amended.pause?.reason !== "user_stop")
          adoptReentry(runId, reenterDagRun({ ...schedulerOptions, initialRecord: amended, reservation }))
      } catch (error) {
        abandon()
        throw error
      }
      return coreManager.snapshot(runId, sessionId)
    })

  const guide = (sessionId: string, runId: DagRunId, command: PausedDagGuideCommand) =>
    reserved(runId, "guidance", () => {
      const record = coreManager.record(runId, sessionId)
      return applyPausedDagGuidance({ ...schedulerOptions, initialRecord: record }, runId, command)
    })

  const cancelNode = (sessionId: string, runId: DagRunId, nodeId: string): Promise<void> =>
    reserved(runId, "cancel_node", () => createPausedNodeCancel(
      () => ({ ...schedulerOptions, initialRecord: coreManager.record(runId, sessionId) }),
      ports.closure,
    )(runId, nodeId))

  return { retry, send, amend, guide, cancelNode }
}
