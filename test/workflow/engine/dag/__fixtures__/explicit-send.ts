// omo packages/senpi-task/src/dag/__fixtures__/explicit-send.ts (oh-my-openagent 26b30fd7af)의 시험을 opencode 세션에 맞췄다.
// Settled DAG runs over the real TaskManager for the explicit-send tests (#11381): a node's child left
// resident, and a refused self-started turn whose stop is held past its budget.
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { DagNodeId, DagRunId } from "../../../../../src/workflow/engine/dag/types"
import {
  categoryNode,
  createE2eFixture,
  definition,
  identityMaterializer,
  parentSessionId,
  type E2eFixture,
} from "./controlled-dag-e2e"
import { ControlledRunner, completed, failed } from "./controlled-runner"

export function fixtureWith(
  roots: string[],
  runner: ControlledRunner,
): E2eFixture {
  const root = fs.mkdtempSync(join(tmpdir(), "senpi-dag-explicit-send-"))
  roots.push(root)
  return createE2eFixture({
    project: root,
    runner,
    materializeSkills: identityMaterializer,
  })
}

export async function settledRun(
  fixture: E2eFixture,
  runner: ControlledRunner,
  nodes: readonly string[],
  fail: string,
) {
  const started = await fixture.start(
    definition(
      "explicit-send",
      nodes.map((id) => categoryNode(id)),
    ),
  )
  const runId = started.snapshot.runId
  await runner.whenStarted(nodes.length)
  for (const id of nodes) runner.settle(id, id === fail ? failed(id) : completed(id))
  await fixture.wait(runId)
  return runId
}

export const taskOf = (fixture: E2eFixture, runId: DagRunId, nodeId: string): string =>
  fixture.taskManager.findOwnedTask({ kind: "dag", runId, nodeId: nodeId as DagNodeId })?.task_id ?? ""

export const send = (fixture: E2eFixture, idOrName: string, callerSessionId = parentSessionId, allScope = true) =>
  fixture.taskManager.sendToTask({
    idOrName,
    message: "one more pass",
    callerSessionId,
    ...(allScope ? { allScope } : {}),
  })
