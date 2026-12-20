// omo packages/senpi-task/src/dag/__fixtures__/controlled-dag-e2e.ts (oh-my-openagent 26b30fd7af)에서 실행기를 세션 포트로 바꿨다.
import { createOpencodeTaskManager } from "../../../../../src/workflow/adapter/task-manager"
import type { TaskManager } from "../../../../../src/workflow/engine/manager/types"
import type { TaskRecordStore } from "../../../../../src/workflow/engine/store/types"
import { createTaskRecordStore } from "../../../../../src/workflow/engine/store/record-store"
import { ImmediateRunner, type ControlledRunner } from "./controlled-runner"
import { parentSessionId, rootSessionId } from "./controlled-dag-definitions"
import { resultPersistingManager } from "./result-persisting-manager"
import { ownedTaskState, ownedTaskStateDir } from "../../store/__fixtures__/owned-task-state"
import type { DagDefinition } from "../../../../../src/workflow/engine/dag/graph"
import { createDagWaitSurface, type DagRunResult } from "../../../../../src/workflow/engine/dag/handle"
import type { RetrySchedule } from "../../../../../src/workflow/engine/dag/infrastructure-retry"
import { createDagManager, type DagManager, type DagRunRecordV1, type DagStartResult } from "../../../../../src/workflow/engine/dag/manager"
import { createDagOwnerResumeFence } from "../../../../../src/workflow/engine/dag/owner-resume-fence"
import {
  createDagScheduler,
  reenterDagRun,
  type DagNodeSendResult,
  type DagRunReentry,
  type DagScheduler,
} from "../../../../../src/workflow/engine/dag/scheduler"
import type { createDagSkillMaterializer } from "../../../../../src/workflow/engine/dag/skills"
import { createDagRunReservations } from "../../../../../src/workflow/engine/dag/run-reservations"
import { createDagFileStore, type DagFileStore } from "../../../../../src/workflow/engine/dag/store"
import { noLiveHolder } from "./reattached-run"
import { pauseDeps } from "../../../runtime/run-pause.test-support"
import type { DagNodeId, DagRunEvent, DagRunId } from "../../../../../src/workflow/engine/dag/types"

export { ControlledRunner, failed } from "./controlled-runner"
export { categoryNode, definition, parentSessionId, rootSessionId } from "./controlled-dag-definitions"
export { resultPersistingManager } from "./result-persisting-manager"

export type E2eFixtureOptions = {
  readonly refusePrompt?: string
  readonly project?: string
  readonly runner?: ControlledRunner
  readonly defaultConcurrency?: number
  readonly materializeSkills?: ReturnType<typeof createDagSkillMaterializer>
  readonly maxRunsPerSession?: number
  readonly scheduleRetry?: RetrySchedule
  /** The DAG self-resume fence is wired like the runtime wires it; false drives a manager without it. */
  readonly resumeFence?: boolean
  /** The fence's view of a cancellation in flight, for a scheduler the test built outside the fixture. */
  readonly cancelling?: (runId: DagRunId) => boolean
  // Cases that assert ordering or diagnostics, not durability, journal in memory (#11632); the crash,
  // torn-tail and retention cases keep the fsync-backed file store, which is what proves durability.
  readonly store?: DagFileStore
  // The ordering case also runs the real task manager on the in-memory record store (#11632); the
  // record store's own durability stays owned by record-store.test.ts on the file store.
}

export type E2eFixture = {
  readonly project: string
  readonly store: DagFileStore
  readonly taskStore: TaskRecordStore
  readonly taskManager: TaskManager
  readonly manager: DagManager
  readonly runner: ControlledRunner
  readonly start: (input: DagDefinition) => Promise<DagStartResult>
  readonly wait: (runId: DagRunId) => Promise<DagRunResult>
  readonly running: (runId: DagRunId) => Promise<DagRunRecordV1>
  readonly events: (runId: DagRunId) => readonly DagRunEvent[]
  readonly whenEvent: (runId: DagRunId, predicate: (event: DagRunEvent) => boolean) => Promise<void>
  readonly whenIdle: (runId: DagRunId) => Promise<void>
  readonly attached: (runId: DagRunId, nodeId: DagNodeId) => Promise<void>
  readonly retry: (runId: DagRunId, nodeIds?: readonly DagNodeId[]) => DagRunReentry
  readonly amend: (input: DagDefinition, runId: DagRunId) => Promise<DagRunReentry>
  readonly send: (runId: DagRunId, nodeId: DagNodeId, message: string) => Promise<DagNodeSendResult>
  readonly cancel: (runId: DagRunId, reason?: string) => Promise<void>
  /** Resolves when the task records its next event of this type. */
  readonly whenTaskEvent: (taskId: string, type: string) => Promise<void>
}

export function createE2eFixture(options: E2eFixtureOptions & { readonly project: string }): E2eFixture {
  const project = options.project
  const store =
    options.store ??
    createDagFileStore({
      project_dir: project,
      task: {
        state_dir: ownedTaskStateDir(project),
        ...(options.maxRunsPerSession === undefined
          ? {}
          : { dag: { max_runs_per_session: options.maxRunsPerSession } }),
      },
    })
  const taskStore = createTaskRecordStore(ownedTaskState(project))
  const runner = options.runner ?? new ImmediateRunner()
  // opencode는 실패의 세부 종류를 주지 않는다. 이 시험은 스케줄러가 읽는 디스크 기록에 원본의 오류 종류를 넣는다.
  runner.onInfrastructureFailure = (id) => taskStore.mutate(id, (task) => ({ ...task, failure_kind: "child-unresponsive" }))
  const adapter = createOpencodeTaskManager({
    sessions: runner, stateDir: taskStore.stateDir, defaultConcurrency: options.defaultConcurrency ?? 16, maxDepth: 1, resumeChildren: true, agents: {}, ...pauseDeps(),
    warn(error) { throw error },
    route: async (spec) => {
      if (spec.prompt === options.refusePrompt) return { code: "unknown_target", message: "no route for the replacement" }
      const agent = spec.category ?? spec.subagent_type ?? "default"
      return { agent: spec.subagent_type ?? "default", model: { providerID: "scripted", id: agent }, prompt: spec.prompt }
    },
  })
  const taskManager = resultPersistingManager(adapter, store)
  if (options.resumeFence !== false) adapter.registerOwnerResumeFence((record) =>
    createDagOwnerResumeFence({
      store,
      cancelling: options.cancelling ?? ((runId) => schedulers.get(runId)?.cancelling() ?? false),
      heldTriggers: { reservations, store, taskManager, hostPid: process.pid, isProcessAlive: (pid) => pid === process.pid },
    })(record),
  )
  let nextRun = 0
  const manager = createDagManager({
    store,
    ownedTasks: taskManager,
    newRunId: () => {
      nextRun += 1
      return `dag-e2e-failure-${nextRun}` as DagRunId
    },
    ...(options.materializeSkills === undefined ? {} : { materializeSkills: options.materializeSkills }),
  })
  const schedulers = new Map<DagRunId, DagScheduler>()
  const reservations = createDagRunReservations()
  const runs = new Map<DagRunId, Promise<DagRunRecordV1>>()
  const waitSurface = createDagWaitSurface({
    store,
    ownedTasks: taskManager,
    subscribe: (runId, listener) => {
      const scheduler = schedulers.get(runId)
      if (scheduler === undefined) throw new Error(`missing scheduler for ${runId}`)
      return scheduler.subscribe(listener)
    },
  })

  return {
    project,
    store,
    taskStore,
    taskManager,
    manager,
    runner,
    attached: (runId, nodeId) =>
      new Promise<void>((resolve) => {
        const scheduler = schedulers.get(runId)
        if (!scheduler) throw new Error("Missing scheduler")
        const record = manager.record(runId, parentSessionId)
        if (record.nodes.some((entry) => entry.id === nodeId && entry.taskId !== undefined)) {
          resolve()
          return
        }
        const unsubscribe = scheduler.subscribe((event) => {
          if (event.type !== "dag.node.task-attached" || event.nodeId !== nodeId) return
          unsubscribe()
          resolve()
        })
      }),
    async start(input) {
      const started = await manager.start({ definition: input, parentSessionId, rootSessionId })
      const runId = started.snapshot.runId
      if (!schedulers.has(runId) && started.snapshot.status === "pending") {
        const scheduler = createDagScheduler({
          reservations,
          store,
          taskManager,
          initialRecord: manager.record(runId, parentSessionId),
          ...(options.scheduleRetry === undefined ? {} : { scheduleRetry: options.scheduleRetry }),
        })
        schedulers.set(runId, scheduler)
        runs.set(runId, scheduler.run())
      }
      return started
    },
    wait: (runId) => waitSurface.wait(runId, parentSessionId),
    running(runId) {
      const running = runs.get(runId)
      if (running === undefined) throw new Error(`missing run promise for ${runId}`)
      return running
    },
    events: (runId) => manager.history({ runId, parentSessionId, limit: 256 }).events,
    whenEvent(runId, predicate) {
      const scheduler = schedulers.get(runId)
      if (scheduler === undefined) throw new Error(`missing scheduler for ${runId}`)
      return new Promise<void>((resolve) => {
        const unsubscribe = scheduler.subscribe((event) => {
          if (!predicate(event)) return
          unsubscribe()
          resolve()
        })
      })
    },
    whenIdle(runId) {
      const scheduler = schedulers.get(runId)
      if (scheduler === undefined) throw new Error(`missing scheduler for ${runId}`)
      return scheduler.whenIdle()
    },
    // The runtime's re-entry seam in miniature: control verbs run against the CURRENT durable
    // record, and the fresh scheduler they build replaces the settled one in the map.
    retry(runId, nodeIds) {
      const controls = nodeControls(runId)
      const reentry = nodeIds === undefined ? controls.retryNode(runId) : controls.retryNode(runId, nodeIds)
      register(runId, reentry)
      return reentry
    },
    async amend(input, runId) {
      await manager.amend({ holder: noLiveHolder, runId, definition: input, parentSessionId })
      const reentry = reenterDagRun({
        reservations,
        store,
        taskManager,
        initialRecord: manager.record(runId, parentSessionId),
        ...(options.scheduleRetry === undefined ? {} : { scheduleRetry: options.scheduleRetry }),
      })
      register(runId, reentry)
      return reentry
    },
    send: (runId, nodeId, message) => nodeControls(runId).sendToNode(runId, nodeId, message),
    cancel: (runId, reason) => nodeControls(runId).cancel(runId, reason),
    whenTaskEvent: (taskId, type) =>
      new Promise<void>((resolve) => {
        const off = taskManager.subscribeChild(taskId, (event) => {
          if (event.type === type) { off(); resolve() }
        })
      }),
  }

  function nodeControls(runId: DagRunId): DagScheduler {
    const existing = schedulers.get(runId)
    if (existing !== undefined) return existing
    const fresh = createDagScheduler({
      reservations,
      store,
      taskManager,
      initialRecord: manager.record(runId, parentSessionId),
    })
    schedulers.set(runId, fresh)
    return fresh
  }

  function register(runId: DagRunId, reentry: DagRunReentry): void {
    schedulers.set(runId, reentry.scheduler)
    runs.set(runId, reentry.run)
  }
}

// Skill materialization with no skills to load: effectivePrompt tracks the submitted prompt, which
// is exactly what createDagSkillMaterializer produces for a node with no load_skills.
export const identityMaterializer: ReturnType<typeof createDagSkillMaterializer> = ({ definition: input }) => ({
  nodes: input.nodes.map((node) => ({ nodeId: node.id, effectivePrompt: node.prompt })),
})
