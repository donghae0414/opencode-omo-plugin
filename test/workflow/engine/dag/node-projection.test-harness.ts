// omo packages/senpi-task/src/dag/node-projection.test-harness.ts (oh-my-openagent 26b30fd7af)의 시험을 opencode 세션에 맞췄다.
import { ControlledRunner as HeldRunner, createE2eFixture } from "./__fixtures__/controlled-dag-e2e"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"


import { createDagManager, type DagManager, type DagRunRecordV1 } from "../../../../src/workflow/engine/dag/manager"
import { createDagScheduler, type DagScheduler } from "../../../../src/workflow/engine/dag/scheduler"
import { createDagFileStore, type DagFileStore } from "../../../../src/workflow/engine/dag/store"
import type { DagRunId } from "../../../../src/workflow/engine/dag/types"
import { createDagRunReservations } from "../../../../src/workflow/engine/dag/run-reservations"
import { ownedTaskState } from "../store/__fixtures__/owned-task-state"

export const PARENT_SESSION_ID = "session-node-projection-parent"

export type ProjectionFixture = {
  readonly project: string
  readonly store: DagFileStore
  readonly manager: DagManager
  readonly runner: HeldRunner
  readonly runId: DagRunId
  readonly scheduler: DagScheduler
  readonly run: Promise<DagRunRecordV1>
  readonly checkpoint: () => DagRunRecordV1
  readonly whenNodeRunning: (nodeId: string) => Promise<void>
}

export const cleanupRoots: string[] = []

export async function startHeldRun(nodeIds: readonly string[]): Promise<ProjectionFixture> {
  const project = fs.mkdtempSync(join(tmpdir(), "senpi-dag-projection-"))
  cleanupRoots.push(project)
  const store = createDagFileStore(ownedTaskState(project))
  fs.mkdirSync(join(store.stateDir, "logs"), { recursive: true })
  const runner = new HeldRunner()
  const { taskManager } = createE2eFixture({ project, runner, store })
  const manager = createDagManager({ store, newRunId: () => "dag-projection-1" as DagRunId })
  const started = await manager.start({
    definition: {
      key: "projection",
      name: "projection",
      nodes: nodeIds.map((id) => ({ id, prompt: `do ${id}`, category: "quick", dependsOn: [] })),
    },
    parentSessionId: PARENT_SESSION_ID,
    rootSessionId: "session-node-projection-root",
  })
  const runId = started.snapshot.runId
  const scheduler = createDagScheduler({
    reservations: createDagRunReservations(),
    store,
    taskManager,
    initialRecord: manager.record(runId, PARENT_SESSION_ID),
  })
  const run = scheduler.run()
  await runner.whenStarted(nodeIds.length)
  const whenNodeRunning = (nodeId: string): Promise<void> => {
    if (manager.record(runId, PARENT_SESSION_ID).nodes.some((node) => node.id === nodeId && node.state === "running")) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const unsubscribe = scheduler.subscribe((event) => {
        if (event.type !== "dag.node.transitioned" || event.nodeId !== nodeId || event.to !== "running") return
        unsubscribe()
        resolve()
      })
    })
  }
  return {
    project,
    store,
    manager,
    runner,
    runId,
    scheduler,
    run,
    whenNodeRunning,
    checkpoint: () => JSON.parse(fs.readFileSync(store.paths.run(runId), "utf8")) as DagRunRecordV1,
  }
}
