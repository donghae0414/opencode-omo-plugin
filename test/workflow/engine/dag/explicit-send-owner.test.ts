// omo packages/senpi-task/src/dag/explicit-send-owner.test.ts (oh-my-openagent 26b30fd7af)의 시험을 opencode 세션에 맞췄다.
import { sendToDagNode } from "../../../../src/workflow/engine/dag/node-send"
import { createDagRunReservations } from "../../../../src/workflow/engine/dag/run-reservations"
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import * as fs from "node:fs"

import type { DagNodeId } from "../../../../src/workflow/engine/dag/types"
import { categoryNode, definition, parentSessionId } from "./__fixtures__/controlled-dag-e2e"
import { ControlledRunner, completed } from "./__fixtures__/controlled-runner"
import { fixtureWith, send, settledRun, taskOf } from "./__fixtures__/explicit-send"

setDefaultTimeout(process.platform === "win32" ? 60_000 : 20_000)

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

// Stack review 1 of #15135: an explicit send to a DAG-owned child asks the owner's decision (the
// self-resume fence) before it reaches the child, and finds a refused turn by the record it resolved,
// whether the caller addressed the task by id or by name.
describe("an explicit send to a DAG-owned child asks the owner first", () => {
  test("#given node A retried, its earlier attempt's child still resident #when that child is sent a message by id #then it is refused with the remedy and nothing is revived", async () => {
    // given
    const runner = new ControlledRunner()
    const fixture = fixtureWith(roots, runner)
    const runId = await settledRun(fixture, runner, ["A"], "A")
    const earlier = taskOf(fixture, runId, "A")
    fixture.retry(runId, ["A" as DagNodeId])
    await runner.whenStarted(2)

    // when
    const outcome = await send(fixture, earlier)

    // then
    expect(outcome).toMatchObject({ kind: "not_continuable", task_id: earlier })
    expect(outcome.kind === "not_continuable" ? outcome.suggestion : "").toContain("Retry the DAG node")
    expect(fixture.taskStore.load(earlier)?.status).toBe("error")
    runner.settle("A", completed("A again"))
    await fixture.wait(runId)
  })

  test("#given a node an amendment removed, its child still resident #when that child is sent a message #then it is refused and nothing is revived", async () => {
    // given
    const runner = new ControlledRunner()
    const fixture = fixtureWith(roots, runner)
    const runId = await settledRun(fixture, runner, ["A", "B"], "")
    const removed = taskOf(fixture, runId, "B")
    await (
      await fixture.amend(definition("explicit-send", [categoryNode("A")]), runId)
    ).run

    // when
    const outcome = await send(fixture, removed)

    // then
    expect(outcome).toMatchObject({ kind: "not_continuable", task_id: removed })
    expect(fixture.taskStore.load(removed)?.status).toBe("completed")
  })

  test("#given a cancelled run whose completed node's child is still resident #when that child is sent a message #then it is refused with the cancelled-run remedy and nothing is revived", async () => {
    // given
    const runner = new ControlledRunner()
    const fixture = fixtureWith(roots, runner)
    const started = await fixture.start(definition("explicit-send", [categoryNode("A"), categoryNode("B")]))
    const runId = started.snapshot.runId
    await runner.whenStarted(2)
    runner.settle("A", completed("A"))
    await fixture.whenEvent(
      runId,
      (event) => event.type === "dag.node.transitioned" && event.nodeId === "A" && event.to === "completed",
    )
    await fixture.cancel(runId, "stop the run")
    const done = taskOf(fixture, runId, "A")

    // when
    const outcome = await send(fixture, done)

    // then
    expect(fixture.manager.record(runId, parentSessionId).status).toBe("cancelled")
    expect(outcome).toMatchObject({ kind: "not_continuable", task_id: done })
    expect(outcome.kind === "not_continuable" ? outcome.suggestion : "").toContain("cancelled")
    expect(fixture.taskStore.load(done)?.status).toBe("completed")
  })

  test("#given a failed run's current claim #when its child is sent a message #then it is revived as the contract says", async () => {
    // given
    const runner = new ControlledRunner()
    const fixture = fixtureWith(roots, runner)
    const runId = await settledRun(fixture, runner, ["A", "B"], "B")
    const current = taskOf(fixture, runId, "A")

    // when
    const outcome = await send(fixture, current)

    // then
    expect(outcome).toMatchObject({ kind: "revived", task_id: current })
    runner.settle("A", completed("A again"))
  })
})

// opencode에는 held 응답이 없다. 이 시험은 세션을 꾸미지 않고 DAG가 받는 계약 값을 직접 준다.
test("a held task message stays held at the DAG boundary", async () => {
  const runner = new ControlledRunner()
  const fixture = fixtureWith(roots, runner)
  const runId = await settledRun(fixture, runner, ["A"], "A")
  const taskId = taskOf(fixture, runId, "A")
  const nodeId = "A" as DagNodeId
  const result = await sendToDagNode({
    store: fixture.store,
    reservations: createDagRunReservations(),
    initialRecord: fixture.manager.record(runId, parentSessionId),
    taskManager: {
      ...fixture.taskManager,
      sendToTask: async ({ idOrName }) => ({ kind: "held", task_id: idOrName, pause_seq: 1, entry_id: "message" }),
    },
  }, runId, nodeId, "follow up")
  expect(result).toEqual({ nodeId, taskId, delivery: "held" })
  expect(fixture.manager.record(runId, parentSessionId).leaseHolderPid).toBeUndefined()
})

test("a failed run holds the revival lease before the child receives its prompt", async () => {
  const runner = new ControlledRunner()
  const fixture = fixtureWith(roots, runner)
  const runId = await settledRun(fixture, runner, ["A"], "A")
  let holder: number | undefined
  runner.onStart = () => { holder = fixture.manager.record(runId, parentSessionId).leaseHolderPid }
  const result = await fixture.send(runId, "A" as DagNodeId, "finish the node")
  runner.settle("A", completed("A"))
  await result.settled
  expect(holder).toBe(process.pid)
  expect(fixture.manager.record(runId, parentSessionId).leaseHolderPid).toBeUndefined()
})
