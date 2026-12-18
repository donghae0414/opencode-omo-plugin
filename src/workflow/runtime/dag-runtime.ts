// omo packages/omo-senpi/src/components/task/dag-runtime.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
import type { OpencodeTaskManager } from "../adapter/types"
import { createDagFileStore, createDagOwnerResumeFence, createDagRecovery, createDagManager, createDagWaitSurface, type DagFileStore, type DagLeaseWatchOptions, type DagNodeSpawnPolicy, type DagManager, type DagRunEvent, type DagRunId, type DagRunRecordV1, type DagStoreConfig } from "../engine/dag/index"
import { listRunRecords } from "../engine/dag/recovery"
import { observeDagSchedulers } from "../engine/dag/scheduler"
import { createDagSkillMaterializer } from "../engine/dag/skills"
import { createDagRunReservations } from "../engine/dag/run-acquisition"
import { ownerLiveness } from "../engine/dag/run-lease"
import { liveRunChildren } from "../engine/dag/run-children-stop"
import type { TaskManager } from "../engine/manager/manager-contract"
import type { TaskPauseMethods } from "../engine/manager/run-pause"
import type { AdmissionBarrier } from "../engine/pause/admission-barrier"
import type { SkillLoader } from "../engine/tools/task/types"
import { admissionTaskManager } from "./dag-admission-task-manager"
import { scheduleDagRetentionSweep, type DagRetentionSweepOptions } from "./dag-retention-sweep"
import { endedChildClosure } from "./dag-paused-cancel"
import { createDagRuntimeControls } from "./dag-runtime-controls"
import { createDagSchedulerRegistry, type OwnedScheduler } from "./dag-scheduler-registry"
import { createDagRecoverySweeps } from "./dag-recovery-sweeps"
import { seedDeliveredSequences } from "./dag-runtime-recovery"
import { createDagRunCancel } from "./dag-run-cancel"
import { createShutdownPause } from "./dag-runtime-shutdown"
import { registerDagPauseSource } from "./dag-runtime-pause-wiring"
import type { EngineRunPause } from "./engine-run-pause"
import type { SessionHolds } from "./session-holds"
import type { DagWakeEvent } from "./dag-wake"
import type { ComponentLogger } from "./logger"

const EVENT_PAGE_SIZE = 1000
type DagRuntimeManager = Omit<DagManager, "attach"> & {
  readonly attach: ReturnType<typeof createDagWaitSurface>["attach"]
}

export interface DagRuntimeDeps {
  readonly projectDir: string
  readonly settings: NonNullable<DagStoreConfig["task"]>
  readonly taskManager: TaskManager & Pick<TaskPauseMethods, "holdTaskInput"> & {
    readonly registerOwnerResumeFence: OpencodeTaskManager["registerOwnerResumeFence"]
  }
  /** 사용자 Stop/Resume의 run-pause이다(`engine-run-pause.ts`). DAG 원천을 여기에 등록한다. */
  readonly runPause: EngineRunPause
  readonly barrier: AdmissionBarrier
  readonly holds: SessionHolds
  readonly loadSkills?: SkillLoader
  readonly wake?: (record: DagRunRecordV1, event: DagWakeEvent) => void
  /**
   * run 사건과 checkpoint 쓰기마다 run의 부모 세션 id로 부른다. TUI footer의 workflow 줄을 다시 만든다(`src/workflow/status-feed.ts`).
   * omo `dag-runtime.ts`의 `mutationListener` -> `scheduleSync`와 같은 자리이다.
   */
  readonly changed?: (parentSessionId: string) => void
  readonly logger: ComponentLogger
  readonly nodeSpawnPolicy?: DagNodeSpawnPolicy
  readonly leaseWatch?: DagLeaseWatchOptions
  readonly retentionSweep?: DagRetentionSweepOptions
}

export type DagRuntime = ReturnType<typeof createDagRuntime>

export function createDagRuntime(deps: DagRuntimeDeps) {
  const dagSettings = deps.settings.dag
  const baseStore = createDagFileStore(
    {
      project_dir: deps.projectDir,
      task: {
        ...(deps.settings.state_dir === undefined ? {} : { state_dir: deps.settings.state_dir }),
        ...(dagSettings === undefined ? {} : { dag: dagSettings }),
      },
    },
    { hasLiveChildren: (record) => liveRunChildren(deps.taskManager, record).length > 0 },
  )
  const runListeners = new Map<DagRunId, Set<(event: DagRunEvent) => void>>()
  const deliveredSeq = new Map<DagRunId, number>()
  const schedulers = new Map<DagRunId, OwnedScheduler>()
  const stoppedAdmissions = new Set<DagRunId>()
  const reservations = createDagRunReservations()
  const liveness = ownerLiveness(deps.leaseWatch ?? {})
  // run id -> 부모 세션 id이다. footer 갱신이 사건마다 checkpoint를 읽지 않게 한다. run의 부모는 바뀌지 않는다.
  const parentSessions = new Map<DagRunId, string>()
  const notifyChanged = (parentSessionId: string): void => {
    try {
      deps.changed?.(parentSessionId)
    } catch (error) {
      deps.logger.warn("DAG status refresh failed", { error })
    }
  }

  const store: DagFileStore = {
    ...baseStore,
    writeCheckpoint(runId, checkpoint) {
      baseStore.writeCheckpoint(runId, checkpoint)
      const parentSessionId = (checkpoint as DagRunRecordV1).parentSessionId
      parentSessions.set(runId, parentSessionId)
      notifyChanged(parentSessionId)
      if (!schedulers.has(runId)) {
        publishDurableEvents(baseStore, runId, deliveredSeq, runListeners, onEvent, deps.logger)
      }
    },
  }
  const materializeSkills = (input: Parameters<ReturnType<typeof createDagSkillMaterializer>>[0]) =>
    createDagSkillMaterializer({ store, cwd: deps.projectDir, loadSkills: deps.loadSkills })(input)
  const coreManager = createDagManager({
    store,
    materializeSkills,
    ownedTasks: deps.taskManager,
    ...(dagSettings === undefined ? {} : { settings: dagSettings }),
  })
  const taskManager = admissionTaskManager(deps.taskManager, (runId) => stoppedAdmissions.has(runId))
  // Every scheduler this runtime builds - first run, re-entry after retry, re-entry after amend -
  // shares one option set so a resumed run keeps the same execution mode, spawn policy, and skill
  // materialization the original admission had.
  const schedulerOptions = {
    store,
    taskManager,
    materializeSkills,
    ...(deps.nodeSpawnPolicy === undefined ? {} : { nodeSpawnPolicy: deps.nodeSpawnPolicy }),
    ...(dagSettings?.subscriber_ring === undefined ? {} : { subscriberRing: dagSettings.subscriber_ring }),
    // The same probe and (required) reservations as recovery and the registry, revive watchers included.
    ...liveness,
    reservations,
  }

  const subscribe = (runId: DagRunId, listener: (event: DagRunEvent) => void): (() => void) => {
    const listeners = runListeners.get(runId) ?? new Set<(event: DagRunEvent) => void>()
    listeners.add(listener)
    runListeners.set(runId, listeners)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) runListeners.delete(runId)
    }
  }

  const publishSchedulerEvent = (event: DagRunEvent): void => {
    if ((deliveredSeq.get(event.runId) ?? 0) >= event.seq) return
    deliveredSeq.set(event.runId, event.seq)
    deliverDurableEvent(onEvent, event, deps.logger)
    for (const listener of runListeners.get(event.runId) ?? []) deliverDurableEvent(listener, event, deps.logger)
  }
  const stopObservingSchedulers = observeDagSchedulers(taskManager, (scheduler) => {
    scheduler.subscribe(publishSchedulerEvent)
  })
  const stopFencingResumes = deps.taskManager.registerOwnerResumeFence(
    createDagOwnerResumeFence({
      store,
      heldTriggers: { ...schedulerOptions, taskManager: deps.taskManager },
      // A held scheduler's cancel, or a cancel of a run no scheduler here holds (in flight on its reservation).
      cancelling: (runId) =>
        schedulers.get(runId)?.scheduler.cancelling() === true || reservations.inFlight(runId) === "cancel",
    }),
  )

  const childClosure = endedChildClosure(deps.taskManager)
  const { holdsRun, ensureScheduled, adoptReentry, adoptInstalled } = createDagSchedulerRegistry({
    schedulers,
    store,
    schedulerOptions,
    logger: deps.logger,
    isProcessAlive: liveness.isProcessAlive,
    reservations,
    recover: (sessionId) => sweeps.recover({ sessionId }),
    closure: childClosure,
  })

  const cancelRun = createDagRunCancel({
    store,
    schedulerOptions,
    schedulers,
    reservations,
    holders: { taskManager: deps.taskManager, hostPid: process.pid, ...liveness },
    holdsRun,
  })
  const cancel = async (sessionId: string, runId: DagRunId, reason?: string): Promise<void> => {
    coreManager.record(runId, sessionId)
    // A user-stopped run then lets the parent's fence for the run go.
    const record = await cancelRun(runId, sessionId, reason)
    if (record === undefined || record.status !== "paused" || record.pause?.reason !== "user_stop") return
    const runRef = { kind: "dag" as const, id: runId }
    await deps.runPause.forgetRun(record.parentSessionId, runRef)
    deps.holds.releaseFences(record.parentSessionId, [runRef])
  }

  // The admission latch is cleared on every re-entry: only recovery's shutdown pause ever sets it, it
  // lives in this closure so it outlives every scheduler, and nothing else ever deletes it - a retry
  // after a pause+resume in the SAME process would otherwise hang forever on the never-resolving
  // admission promise instead of starting a child.
  const clearAdmissionLatch = (runId: DagRunId): void => {
    stoppedAdmissions.delete(runId)
  }

  const controls = createDagRuntimeControls({
    coreManager,
    schedulerOptions,
    schedulers,
    reservations,
    holdsRun,
    closure: childClosure,
    clearAdmissionLatch,
    adoptReentry,
  })

  const waitSurface = createDagWaitSurface({ store, subscribe, cancel: (runId, reason) => {
    const record = store.readCheckpoint<DagRunRecordV1>(runId)
    if (record !== null) return cancel(record.parentSessionId, runId, reason)
  }, ownedTasks: taskManager })
  const wait = async (runId: DagRunId, parentSessionId: string) => {
    const result = await waitSurface.wait(runId, parentSessionId)
    const owned = schedulers.get(runId)
    if (owned !== undefined) await owned.scheduler.whenIdle()
    return result
  }
  const manager: DagRuntimeManager = {
    ...coreManager,
    async start(params) {
      const result = await coreManager.start(params)
      // A reused run left `running` by a scheduler this runtime does not hold is recovery's: the
      // claim takes it only when its lease holder is gone.
      if (!ensureScheduled(result.snapshot.runId, params.parentSessionId))
        await sweeps.recover({ sessionId: params.parentSessionId })
      return result
    },
    attach: waitSurface.attach,
  }
  // 깨우기(결정 Q3)가 footer보다 먼저이다. footer 갱신이 실패해도 깨우기는 이미 끝났다.
  function onEvent(event: DagRunEvent): void {
    switch (event.type) {
      case "dag.run.paused":
      case "dag.run.completed":
      case "dag.run.failed":
      case "dag.run.cancelled": {
        const record = baseStore.readCheckpoint<DagRunRecordV1>(event.runId)
        if (record === null) return
        parentSessions.set(event.runId, record.parentSessionId)
        deps.wake?.(record, event)
      }
    }
    const parentSessionId = parentSessions.get(event.runId) ?? readParentSession(event.runId)
    if (parentSessionId !== undefined) notifyChanged(parentSessionId)
  }
  function readParentSession(runId: DagRunId): string | undefined {
    const record = baseStore.readCheckpoint<DagRunRecordV1>(runId)
    if (record === null) return undefined
    parentSessions.set(runId, record.parentSessionId)
    return record.parentSessionId
  }

  const recovery = createDagRecovery({ store, taskManager, ...liveness, isRunHeldInProcess: holdsRun,
    reservations, nodeSpawnPolicy: deps.nodeSpawnPolicy, subscriberRing: dagSettings?.subscriber_ring,
    stopAdmission: (runId) => stoppedAdmissions.add(runId),
  })
  const sessionIds = () => [...new Set(listRunRecords(baseStore).map((record) => record.parentSessionId))]
  const sweeps = createDagRecoverySweeps({
    leaseWatch: deps.leaseWatch ?? {},
    logger: deps.logger,
    install: (scope) => recovery.installPausedRuns(scope.sessionId, adoptInstalled),
    afterSweep(sessionId) {
      for (const record of listRunRecords(baseStore)) {
        if (record.parentSessionId === sessionId) ensureScheduled(record.runId, sessionId)
      }
    },
    onRecovered: () => undefined,
  })
  const unregisterPauseSource = registerDagPauseSource({
    deps: { runPause: deps.runPause, barrier: deps.barrier, manager: deps.taskManager, logger: deps.logger },
    coreManager,
    store,
    schedulerOptions,
    schedulers,
    reservations,
    stoppedAdmissions,
    clearAdmissionLatch,
    recovery,
    adoptInstalled,
    cancelRun,
  })
  const stopRetentionSweep = scheduleDagRetentionSweep(baseStore, deps)
  return {
    ...controls,
    manager,
    wait,
    cancel,
    taskRecord: (taskId: string) => deps.taskManager.get(taskId),
    async recover() {
      const records = listRunRecords(baseStore)
      seedDeliveredSequences(baseStore, records, deliveredSeq)
      for (const sessionId of new Set(records.map((record) => record.parentSessionId))) {
        await sweeps.recover({ sessionId })
      }
    },
    pauseForShutdown: createShutdownPause({
      sweeps, reservations, schedulers, recovery, sessionIds,
      sessionRuns: (sessionId) => listRunRecords(baseStore).filter((run) => run.parentSessionId === sessionId).map((run) => run.runId),
    }),
    dispose() {
      stopRetentionSweep()
      unregisterPauseSource()
      stopObservingSchedulers()
      stopFencingResumes()
      sweeps.cancelWatches()
      runListeners.clear()
      parentSessions.clear()
    },
  }
}

function publishDurableEvents(
  store: DagFileStore,
  runId: DagRunId,
  delivered: Map<DagRunId, number>,
  listeners: ReadonlyMap<DagRunId, ReadonlySet<(event: DagRunEvent) => void>>,
  onEvent: (event: DagRunEvent) => void,
  logger: ComponentLogger,
): void {
  let sinceSeq = delivered.get(runId) ?? 0
  for (;;) {
    const page = store.readEvents(runId, sinceSeq, { limit: EVENT_PAGE_SIZE })
    for (const event of page.events) {
      delivered.set(runId, event.seq)
      deliverDurableEvent(onEvent, event, logger)
      for (const listener of listeners.get(runId) ?? []) deliverDurableEvent(listener, event, logger)
    }
    if (!page.hasMore) return
    sinceSeq = page.nextSinceSeq
  }
}

function deliverDurableEvent(listener: (event: DagRunEvent) => void, event: DagRunEvent, logger: ComponentLogger): void {
  try {
    listener(event)
  } catch (error) {
    logger.error("DAG runtime subscriber failed", { error })
  }
}

