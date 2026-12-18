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
    held: () => false,
    notify: () => undefined,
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

// 부모가 run 끝을 아는 길은 이 깨우기 하나뿐이다(결정 Q3). 모델을 못 읽어도, 전송이 실패해도 사건을 잃지 않는다.
function failingFixture(options: { readonly modelFails?: boolean; readonly sendFailures?: number }) {
  const delivered: { seq: number; text: string }[] = []
  const warnings: unknown[] = []
  let failures = options.sendFailures ?? 0
  const wake = createDagWake({
    async modelFor() {
      if (options.modelFails) throw new Error("session.get failed")
      return "gpt-6.2-astra"
    },
    async send(message) {
      if (failures > 0) {
        failures--
        throw new Error("session.synthetic failed")
      }
      delivered.push(message)
    },
    warn(error) { warnings.push(error) },
    held: () => false,
    notify: () => undefined,
  })
  return { wake, delivered, warnings }
}
const terminal = { ...event, type: "dag.run.completed", counts, seq: 30 } as const

test("a parent model lookup failure still wakes the parent with the default directive", async () => {
  const { wake, delivered, warnings } = failingFixture({ modelFails: true })
  wake.onRunEvent(run, terminal)
  await wake.drain()
  expect(delivered.map((item) => item.seq)).toEqual([30])
  expect(delivered[0]?.text).toContain("DAG SUBAGENT COMPLETION")
  expect(warnings).toHaveLength(1)
})

test("a failed send is retried once and the delivered event is not sent again", async () => {
  const { wake, delivered, warnings } = failingFixture({ sendFailures: 1 })
  wake.onRunEvent(run, terminal)
  await wake.drain()
  wake.onRunEvent(run, terminal)
  await wake.drain()
  expect(delivered.map((item) => item.seq)).toEqual([30])
  expect(warnings).toEqual([])
})

test("an event whose sends all failed is sent when it is reported again", async () => {
  const { wake, delivered, warnings } = failingFixture({ sendFailures: 2 })
  wake.onRunEvent(run, terminal)
  await wake.drain()
  expect(delivered).toEqual([])
  expect(warnings).toHaveLength(1)
  wake.onRunEvent(run, terminal)
  await wake.drain()
  expect(delivered.map((item) => item.seq)).toEqual([30])
})

test("two different runs do not share a wake sequence dedupe key", async () => {
  const { wake, delivered } = fixture()
  const other = { runId: "dag_2" as DagRunId, name: "docs", parentSessionId: "other-session" }
  wake.onRunEvent(run, { ...event, type: "dag.run.cancelled", counts, seq: 5 })
  wake.onRunEvent(other, { ...event, runId: other.runId, type: "dag.run.completed", counts, seq: 5 })
  await wake.drain()
  expect(delivered.map((item) => item.sessionID).sort()).toEqual([other.parentSessionId, run.parentSessionId])
})
