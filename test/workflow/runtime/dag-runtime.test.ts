// omo packages/omo-senpi/src/components/task/dag-runtime.test.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
import { expect, onTestFinished, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDagFileStore, type DagRunId } from "../../../src/workflow/engine/dag/index"
import { listRunRecords } from "../../../src/workflow/engine/dag/recovery"
import type { DagRunRecordV1 } from "../../../src/workflow/engine/dag/manager"
import { createDagRuntime } from "../../../src/workflow/runtime/dag-runtime"
import type { DagWakeEvent } from "../../../src/workflow/runtime/dag-wake"
import { fakeTaskManager, within } from "./dag-runtime-recovery.test-support"
import { runtimePause } from "./run-pause.test-support"
import { node, pausedRecord } from "../engine/dag/__fixtures__/reattached-run"

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }

function fixture() {
  const projectDir = mkdtempSync(join(tmpdir(), "opencode-workflow-runtime-"))
  const settings = { state_dir: join(projectDir, "state") }
  onTestFinished(() => rmSync(projectDir, { recursive: true, force: true }))
  const store = createDagFileStore({ project_dir: projectDir, task: settings })
  const events: Array<{ readonly owner: string; readonly event: DagWakeEvent }> = []
  const open = (taskManager = fakeTaskManager()) => createDagRuntime({ projectDir, settings, logger, taskManager,
    ...runtimePause(settings.state_dir, taskManager),
    wake: (record, event) => { events.push({ owner: record.parentSessionId, event }) },
  })
  return { store, open, events, projectDir, settings }
}

test("startup claims shutdown-paused runs owned by multiple sessions without replaying old wake events", async () => {
  const { store, open, events } = fixture()
  const parents = ["parent-a", "parent-b"]
  const records = parents.map((parent) => {
    const { previousLeaseHolderPid: _, ...base } = pausedRecord({ key: parent, name: parent, nodes: [node(parent)] }, {})
    const runId = `run-${parent}` as DagRunId
    const record: DagRunRecordV1 = { ...base, runId, parentSessionId: parent, rootSessionId: parent, checkpointSeq: 1 }
    store.appendEvent({ type: "dag.run.paused", reason: "session_shutdown", schemaVersion: 1, runId,
      seq: 1, at: record.updatedAt, lane: "boundary" })
    store.writeCheckpoint(runId, record)
    return record
  })
  const runtime = open()
  onTestFinished(() => runtime.dispose())
  await within(runtime.recover(), "recovery setup")
  const results = await within(Promise.all(records.map((rec) => runtime.wait(rec.runId, rec.parentSessionId))), "both recovered runs")
  expect(results.map((result) => result.status)).toEqual(["completed", "completed"])
  expect(events.map(({ owner, event }) => [owner, event.type]).sort()).toEqual(parents.map((owner) => [owner, "dag.run.completed"]))
})

test("a footer refresh that throws neither stops the settle wake nor the run, and it is told the parent session", async () => {
  // given footer 갱신이 던지는 runtime
  const projectDir = mkdtempSync(join(tmpdir(), "opencode-workflow-runtime-"))
  const settings = { state_dir: join(projectDir, "state") }
  onTestFinished(() => rmSync(projectDir, { recursive: true, force: true }))
  const taskManager = fakeTaskManager()
  const woken: string[] = []
  const changed: string[] = []
  const warnings: string[] = []
  const runtime = createDagRuntime({ projectDir, settings, taskManager, ...runtimePause(settings.state_dir, taskManager),
    logger: { ...logger, warn: (message) => void warnings.push(message) },
    wake: (_record, event) => void woken.push(event.type),
    changed: (parentSessionId) => {
      changed.push(parentSessionId)
      throw new Error("footer down")
    },
  })
  onTestFinished(() => runtime.dispose())

  // when
  const { snapshot } = await runtime.manager.start({
    parentSessionId: "parent", rootSessionId: "parent", definition: { key: "footer", name: "Footer", nodes: [node("only")] },
  })
  const result = await within(runtime.wait(snapshot.runId, "parent"), "the run with a failing footer refresh")

  // then
  expect(result.status).toBe("completed")
  expect(woken).toEqual(["dag.run.completed"])
  expect(changed.length).toBeGreaterThan(0)
  expect(new Set(changed)).toEqual(new Set(["parent"]))
  expect(warnings.length).toBe(changed.length)
})

test("a checkpoint write with no run event, the start's lease claim, refreshes the footer of the parent session once", async () => {
  // given 실제 runtime에서 start는 pending checkpoint에 lease만 더해 쓰고, 그때는 run 사건을 내지 않는다(dag.run.started는 그 뒤)
  const { store, projectDir, settings } = fixture()
  const taskManager = fakeTaskManager()
  const seen: Array<{ readonly parent: string; readonly status: string; readonly leaseHolderPid?: number }> = []
  const runtime = createDagRuntime({ projectDir, settings, logger, taskManager,
    ...runtimePause(settings.state_dir, taskManager),
    changed: (parentSessionId) => {
      for (const record of listRunRecords(store)) {
        seen.push({ parent: parentSessionId, status: record.status, leaseHolderPid: record.leaseHolderPid })
      }
    },
  })
  onTestFinished(() => runtime.dispose())

  // when
  const { snapshot } = await runtime.manager.start({
    parentSessionId: "parent", rootSessionId: "parent", definition: { key: "claim", name: "Claim", nodes: [node("only")] },
  })
  await within(runtime.wait(snapshot.runId, "parent"), "the run whose lease claim is watched")

  // then
  expect(seen.filter((entry) => entry.status === "pending" && entry.leaseHolderPid === process.pid))
    .toEqual([{ parent: "parent", status: "pending", leaseHolderPid: process.pid }])
})

test("a missing skill records a diagnostic but does not fail the run", async () => {
  const { open } = fixture()
  const runtime = open()
  onTestFinished(() => runtime.dispose())
  const { snapshot } = await runtime.manager.start({
    parentSessionId: "parent", rootSessionId: "parent",
    definition: { key: "missing", name: "Missing", nodes: [{ ...node("only"), load_skills: ["not-a-real-workflow-skill"] }] },
  })
  expect(snapshot.diagnostics).toContainEqual(expect.objectContaining({ kind: "missing_skill", skill: "not-a-real-workflow-skill" }))
  expect((await within(runtime.wait(snapshot.runId, "parent"), "the run with a missing skill")).status).toBe("completed")
})
