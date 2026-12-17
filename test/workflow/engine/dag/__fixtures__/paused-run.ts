// omo packages/senpi-task/src/dag/__fixtures__/paused-run.ts (oh-my-openagent 26b30fd7af)의 시험을 opencode 세션에 맞췄다.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ControlledRunner, createE2eFixture } from "./controlled-dag-e2e"
import { compileDag, type DagDefinition } from "../../../../../src/workflow/engine/dag/graph"
import type { DagRunRecordV1 } from "../../../../../src/workflow/engine/dag/manager"
import { createDagFileStore } from "../../../../../src/workflow/engine/dag/store"
import type { DagNodeId, DagRunId } from "../../../../../src/workflow/engine/dag/types"
import type { DagSchedulerOptions } from "../../../../../src/workflow/engine/dag/scheduler"
import { createDagRunReservations } from "../../../../../src/workflow/engine/dag/run-reservations"
import { ownedTaskState } from "../../store/__fixtures__/owned-task-state"

const projects: string[] = []

export function cleanupProjects() {
  for (const project of projects.splice(0)) rmSync(project, { recursive: true, force: true })
}

export async function pausedRun() {
  const project = mkdtempSync(join(tmpdir(), "paused-run-"))
  projects.push(project)
  const f = createE2eFixture({ project, runner: new ControlledRunner(), resumeFence: false })
  const h = { project, runner: f.runner, manager: f.taskManager, store: f.taskStore }
  const started = await h.manager.startOwned({ depth: 1, parent_session_id: "parent-1", prompt: "do b", category: "quick" },
    { kind: "dag", runId: "paused" as DagRunId, nodeId: "b" as DagNodeId, fingerprint: "paused" })
  if (started.kind !== "started") throw new Error("expected a started child")
  h.store.mutate(started.task_id, (task) => ({ ...task, status: "paused", updated_at: new Date(0).toISOString() }))
  const definition: DagDefinition = {
    key: "paused-controls",
    name: "paused controls",
    nodes: [
      { id: "a", category: "quick", prompt: "a" },
      { id: "b", category: "quick", prompt: "b", dependsOn: ["a"] },
      { id: "c", category: "quick", prompt: "c", dependsOn: ["b"] },
    ],
  }
  const at = new Date(0).toISOString()
  const compiled = compileDag(definition, { at })
  if (!compiled.ok) throw new Error("invalid fixture definition")
  const runId = "paused-controls" as DagRunId
  const store = createDagFileStore(ownedTaskState(h.project))
  const record: DagRunRecordV1 = {
    schemaVersion: 1,
    checkpointSeq: 0,
    runId,
    runKey: definition.key,
    name: definition.name,
    parentSessionId: "parent-1",
    rootSessionId: "parent-1",
    definitionFingerprint: "fixture",
    definition: { ...definition, nodes: definition.nodes.map((node) => ({ ...node, effectivePrompt: node.prompt })) },
    status: "paused",
    pause: { reason: "user_stop", pauseSeq: 7 },
    generation: 1,
    createdAt: at,
    updatedAt: at,
    nodes: compiled.nodes.map((node) =>
      node.id === "a"
        ? { ...node, state: "completed", output: "keep-a" }
        : node.id === "b"
          ? { ...node, state: "paused", taskId: started.task_id, attempt: 1 }
          : { ...node, state: "blocked" },
    ),
    edges: compiled.edges,
    waves: compiled.waves,
    criticalPath: compiled.criticalPath,
    bottlenecks: compiled.bottlenecks,
    diagnostics: compiled.diagnostics,
  }
  store.writeCheckpoint(runId, record)
  const options: DagSchedulerOptions = {
    reservations: createDagRunReservations(),
    store,
    taskManager: h.manager,
    initialRecord: record,
    now: () => 0,
  }
  const read = () => {
    const current = store.readCheckpoint<DagRunRecordV1>(runId)
    if (current === null) throw new Error("fixture checkpoint disappeared")
    return current
  }
  return {
    ...h,
    definition,
    taskStore: h.store,
    store,
    record,
    options,
    read,
    runId,
    taskId: started.task_id,
    b: "b" as DagNodeId,
    c: "c" as DagNodeId,
  }
}
