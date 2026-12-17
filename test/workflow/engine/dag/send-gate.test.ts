// omo packages/senpi-task/src/dag/send-gate.test.ts (oh-my-openagent 26b30fd7af)의 시험을 opencode 세션에 맞췄다.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { DagRunRecordV1 } from "../../../../src/workflow/engine/dag/manager"
import { createDagScheduler } from "../../../../src/workflow/engine/dag/scheduler"
import type { DagNodeId } from "../../../../src/workflow/engine/dag/types"
import {
  categoryNode,
  createE2eFixture,
  definition,
  identityMaterializer,
  parentSessionId,
} from "./__fixtures__/controlled-dag-e2e"
import { ControlledRunner, completed } from "./__fixtures__/controlled-runner"
import { createDagRunReservations } from "../../../../src/workflow/engine/dag/run-reservations"

setDefaultTimeout(process.platform === "win32" ? 60_000 : 20_000)

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function project(): string {
  const root = fs.mkdtempSync(join(tmpdir(), "senpi-dag-send-gate-"))
  roots.push(root)
  return root
}

async function sendAnswer(send: Promise<unknown>): Promise<string> {
  return send.then(
    () => "sent",
    (error: { readonly code?: string }) => error.code ?? "error",
  )
}

test("#11381 #given a failed replacement whose node still names the superseded attempt's task #when the node is sent a message #then the old definition's child is never revived", async () => {
  // given
  const runner = new ControlledRunner()
  const fixture = createE2eFixture({
    project: project(),
    runner,
    materializeSkills: identityMaterializer,
    refusePrompt: "do A-fixed",
  })
  const started = await fixture.start(definition("send-superseded", [categoryNode("A")]))
  const runId = started.snapshot.runId
  await runner.whenStarted(1)
  runner.settle("A", completed("A"))
  await fixture.wait(runId)
  const old = fixture.taskManager.findOwnedTask({ kind: "dag", runId, nodeId: "A" as DagNodeId })?.task_id
  const reentry = await fixture.amend(
    definition("send-superseded", [categoryNode("A", [], { prompt: "do A-fixed" })]),
    runId,
  )
  const failedRun = await reentry.run
  expect(failedRun.nodes[0]).toMatchObject({ state: "failed", taskId: old })

  // when
  const answer = await sendAnswer(fixture.send(runId, "A" as DagNodeId, "one more pass"))

  // then
  expect(answer).toBe("node_not_continuable")
  expect(runner.startedSpecs).toHaveLength(1)
  expect(fixture.taskStore.load(old ?? "")?.status).toBe("completed")
})
