// omo packages/senpi-task/src/dag/explicit-send-scope.test.ts (oh-my-openagent 26b30fd7af)의 시험을 opencode 세션에 맞췄다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import * as fs from "node:fs"

import type { SendOutcome } from "../../../../src/workflow/engine/steering"
import type { DagNodeId } from "../../../../src/workflow/engine/dag/types"
import { categoryNode, definition, parentSessionId, type E2eFixture } from "./__fixtures__/controlled-dag-e2e"
import { ControlledRunner, completed } from "./__fixtures__/controlled-runner"
import { fixtureWith, send, settledRun, taskOf } from "./__fixtures__/explicit-send"

setDefaultTimeout(process.platform === "win32" ? 60_000 : 20_000)

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

// Stack review 2 of #15135: the scope decision comes first. A caller outside a task's session sees only
// steering's missing-id answer, at once, whatever the task's DAG claim, run status or refused-stop state.
const OUTSIDER = "session-of-someone-else"

const sendFromOutside = (fixture: E2eFixture, taskId: string) => send(fixture, taskId, OUTSIDER, false)

const MISSING = "st_00000000"

function swapped<T>(value: T, input: string): T {
  return JSON.parse(JSON.stringify(value).replaceAll(MISSING, input)) as T
}

async function missingAnswer(fixture: E2eFixture, taskId: string): Promise<SendOutcome> {
  return swapped(await sendFromOutside(fixture, MISSING), taskId)
}

describe("an out-of-scope send learns nothing but the missing-id answer", () => {
  test("#given a superseded attempt's resident child #when a caller outside its session sends to it #then the answer is the missing-id answer and the child is untouched", async () => {
    // given
    const runner = new ControlledRunner()
    const fixture = fixtureWith(roots, runner)
    const runId = await settledRun(fixture, runner, ["A"], "A")
    const earlier = taskOf(fixture, runId, "A")
    fixture.retry(runId, ["A" as DagNodeId])
    await runner.whenStarted(2)

    // when
    const outcome = await sendFromOutside(fixture, earlier)

    // then
    expect(outcome).toEqual(await missingAnswer(fixture, earlier))
    expect(fixture.taskStore.load(earlier)?.status).toBe("error")
    runner.settle("A", completed("A again"))
    await fixture.wait(runId)
  })

  test("#given a cancelled run's resident child #when a caller outside its session sends to it #then the answer is the missing-id answer and the child is untouched", async () => {
    // given
    const runner = new ControlledRunner()
    const fixture = fixtureWith(roots, runner)
    const started = await fixture.start(definition("scope-cancelled", [categoryNode("A"), categoryNode("B")]))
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
    const outcome = await sendFromOutside(fixture, done)

    // then
    expect(outcome).toEqual(await missingAnswer(fixture, done))
    expect(fixture.taskStore.load(done)?.status).toBe("completed")
  })
})

test("#given a current claim whose refused turn's stop is held at its gate #when a caller outside its session sends to it #then the missing-id answer comes while the stop is still held, and the record is untouched", async () => {
    // given
    const runner = new ControlledRunner()
    const fixture = fixtureWith(roots, runner)
    const runId = await settledRun(fixture, runner, ["A", "B"], "B")
    const taskA = taskOf(fixture, runId, "A")
    const first = runner.child("A").holdStops()
    void runner.selfResume("A")
    await first.reached
    const second = runner.child("A").holdStops()

    // when
    const answer = sendFromOutside(fixture, taskA)
    const settledFirst = await Promise.race([
      answer.then(() => "answered while the stop was held"),
      second.reached.then(() => "waited behind the stop"),
    ])

    // then
    expect(settledFirst).toBe("answered while the stop was held")
    expect(await answer).toEqual(await missingAnswer(fixture, taskA))
    expect(fixture.taskStore.load(taskA)?.status).toBe("completed")
    first.release()
    second.release()
  })
