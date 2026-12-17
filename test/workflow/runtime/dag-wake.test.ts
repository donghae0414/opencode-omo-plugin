// omo packages/omo-senpi/src/components/task/dag-wake.test.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
import { expect, test } from "bun:test"
import type { DagRunId } from "../../../src/workflow/engine/dag/index"
import { createDagWake } from "../../../src/workflow/runtime/dag-wake"

const run = { runId: "dag_1" as DagRunId, name: "release-pipeline", parentSessionId: "parent-session" }
const event = { schemaVersion: 1, runId: run.runId, at: "2026-08-25T00:00:00Z", lane: "boundary" } as const
const counts = { total: 4, pending: 0, blocked: 0, scheduled: 0, running: 0, completed: 3, failed: 1, cancelled: 0, skipped: 0 }

function fixture() {
  const delivered: { sessionID: string; seq: number; text: string; resume: boolean }[] = []
  const wake = createDagWake({
    modelFor: async (sessionID) => sessionID === run.parentSessionId ? "gpt-6.2-astra" : undefined,
    async send(message) { delivered.push(message) },
    warn(error) { throw error },
  })
  return { wake, delivered }
}

test("a repeated event sequence sends one wake to its owner, but a pause and a terminal event each send one", async () => {
  const { wake, delivered } = fixture()
  const paused = { ...event, type: "dag.run.paused", reason: "session_shutdown", seq: 10 } as const
  const completed = { ...event, type: "dag.run.completed", counts, seq: 30 } as const
  wake.onRunEvent(run, paused)
  wake.onRunEvent(run, paused)
  wake.onRunEvent(run, completed)
  wake.onRunEvent(run, completed)
  await wake.drain()
  expect(delivered.map(({ sessionID, seq, resume }) => ({ sessionID, seq, resume }))).toEqual([
    { sessionID: run.parentSessionId, seq: 10, resume: false },
    { sessionID: run.parentSessionId, seq: 30, resume: true },
  ])
})

test("two different runs do not share a wake sequence dedupe key", async () => {
  const { wake, delivered } = fixture()
  const other = { runId: "dag_2" as DagRunId, name: "docs", parentSessionId: "other-session" }
  wake.onRunEvent(run, { ...event, type: "dag.run.cancelled", counts, seq: 5 })
  wake.onRunEvent(other, { ...event, runId: other.runId, type: "dag.run.completed", counts, seq: 5 })
  await wake.drain()
  expect(delivered.map((item) => item.sessionID).sort()).toEqual([other.parentSessionId, run.parentSessionId])
})
