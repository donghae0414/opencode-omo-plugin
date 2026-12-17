import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createOpencodeTaskManager } from "../../../src/workflow/adapter/task-manager"
import type { DagNodeId, DagRunId } from "../../../src/workflow/engine/dag/types"
import { completed, ControlledRunner, failed } from "../engine/dag/__fixtures__/controlled-runner"

const cleanup: (() => void)[] = []
afterEach(() => { for (const close of cleanup.splice(0)) close() })

function fixture() {
  const stateDir = mkdtempSync(join(tmpdir(), "workflow-adapter-"))
  const sessions = new ControlledRunner()
  function open() {
    const manager = createOpencodeTaskManager({
      stateDir, sessions, defaultConcurrency: 1,
      route: async (spec) => ({
        agent: "test-agent", model: { providerID: "test", id: spec.model ?? "first" }, prompt: "do " + spec.prompt,
      }),
    })
    cleanup.unshift(() => manager.dispose())
    return manager
  }
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }))
  const manager = open()
  async function start(name: string, model?: string) {
    const result = await manager.startOwned({ prompt: name, model, parent_session_id: "parent", depth: 1 }, {
      kind: "dag", runId: "run" as DagRunId, nodeId: name as DagNodeId, fingerprint: name,
    })
    if (result.kind !== "started") throw new Error(result.kind)
    return result.task_id
  }
  return { manager, start, open, sessions }
}

test("a concurrent owner claim creates one internal session and persists its result", async () => {
  const { manager, sessions, start } = fixture()
  const [id, duplicate] = await Promise.all([start("A"), start("A")])
  expect(duplicate).toBe(id)
  expect(sessions.sessions.size).toBe(1)
  const session = sessions.child("A")
  expect(session.creation).not.toHaveProperty("parentID")
  expect(session.creation).toMatchObject({
    agent: "test-agent", model: { providerID: "test", id: "first" },
    metadata: { "opencode-omo-plugin.internal": "workflow", runId: "run", nodeId: "A", taskId: id },
  })
  session.settle(completed("A"))
  expect(await manager.waitFor(id)).toMatchObject({
    child_session_id: session.id, host_pid: process.pid, owner: { nodeId: "A" }, status: "completed", final_response: "output:A",
  })
})

test("steer keeps the active epoch; revive starts a fresh epoch until the session is removed", async () => {
  const { manager, start, sessions } = fixture()
  const id = await start("A")
  const send = () => manager.sendToTask({ idOrName: id, message: "again" })
  expect((await send()).kind).toBe("steered")
  expect(sessions.child("A").prompts.at(-1)).toEqual({ sessionID: sessions.child("A").id, text: "again", delivery: "steer" })
  sessions.settle("A", failed("A"))
  const failedRun = await manager.waitFor(id)
  expect(failedRun.status).toBe("error")
  expect(await send()).toMatchObject({ kind: "revived", run_epoch: failedRun.notification.run_epoch + 1 })
  sessions.settle("A", completed("A"))
  await manager.waitFor(id)
  sessions.remove(sessions.child("A").id)
  expect((await send()).kind).toBe("not_continuable")
  expect(manager.get(id)?.status).toBe("completed")
})

test("a model queue drains in FIFO order only after the interrupted session stops", async () => {
  const { manager, sessions, start } = fixture()
  const first = await start("A")
  const next = await start("B")
  await start("C")
  await start("D", "second")
  const prompts = () => sessions.startedSpecs.map((s) => s.prompt)
  expect(prompts()).toEqual(["do A", "do D"])
  const stop = sessions.child("A").holdStops()
  const cancellation = manager.cancelTask(first)
  await stop.reached
  expect(manager.get(first)?.status).toBe("running")
  expect(manager.get(next)?.status).toBe("pending")
  stop.release()
  await cancellation
  expect(manager.get(first)?.status).toBe("cancelled")
  await sessions.whenStarted(3)
  sessions.settle("B", completed("B"))
  await sessions.whenStarted(4)
  expect(prompts()).toEqual(["do A", "do D", "do B", "do C"])
})

test.each(["allow", "hold", "retire"] as const)("self-resume follows the %s verdict", async (verdict) => {
  const { manager, sessions, start } = fixture()
  const id = await start("A")
  sessions.settle("A", completed("A"))
  await manager.waitFor(id)
  manager.registerOwnerResumeFence(() => verdict === "allow" ? { kind: "allow" }
    : { kind: "refuse", disposition: verdict, reason: "owner decision" })
  const confirmed = new Promise<void>((resolve) => manager.subscribeChild(id, (e) => {
    if (e.type === "task_self_resume_stop_confirmed") resolve()
  }))
  await sessions.selfResume("A")
  if (verdict === "allow") {
    expect(manager.get(id)?.status).toBe("running")
    sessions.settle("A", completed("resumed"))
    expect((await manager.waitFor(id)).final_response).toBe("output:resumed")
    return
  }
  await confirmed
  expect(sessions.child("A").stops.aborted).toBe(1)
  expect(manager.get(id)?.status).toBe("completed")
  const sent = await manager.sendToTask({ idOrName: id, message: "continue" })
  expect(sent.kind).toBe(verdict === "hold" ? "revived" : "not_continuable")
})

test("restart re-prompts only dropped executions and reattaches the same child once", async () => {
  const { manager, start, open, sessions } = fixture()
  const id = await start("A")
  const settled = await start("B", "second")
  manager.dispose()
  sessions.settle("B", completed("B"))
  sessions.restart()
  const replacement = open()
  await replacement.recoverDropped()
  await replacement.recoverDropped()
  expect(sessions.child("A").prompts.map((p) => p.text)).toEqual(["do A", "Continue the interrupted task from where you left off."])
  expect(sessions.child("B").prompts).toHaveLength(1)
  expect(replacement.get(settled)?.final_response).toBe("output:B")
  sessions.settle("A", completed("restored"))
  expect((await replacement.waitFor(id)).final_response).toBe("output:restored")
})
