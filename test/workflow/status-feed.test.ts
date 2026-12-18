// src/workflow/status-feed.ts의 시험이다. omo dag-status-ui.test.ts처럼 timer를 주입받아 sleep 없이 debounce와 1초 갱신을 직접 돌린다.
// 가짜 manager의 list와 snapshot은 실제 manager(engine/dag/manager.ts)의 요약·snapshot 필드 중 footer가 읽는 것만 둔다.
import { describe, expect, it } from "bun:test"
import { createWorkflowStatusFeed, type WorkflowStatusTimers } from "../../src/workflow/status-feed.ts"
import type { DagStatusManager, DagStatusRunSnapshot } from "../../src/workflow/status-rows.ts"

type Run = DagStatusRunSnapshot & { createdAt: string }

function fakeTimers() {
  let next = 1
  const pending = new Map<number, { readonly callback: () => void; readonly ms: number }>()
  const timers: WorkflowStatusTimers = {
    set(callback, ms) {
      const id = next++
      pending.set(id, { callback, ms })
      return id
    },
    clear: (handle) => void pending.delete(handle as number),
  }
  return {
    timers,
    count: (ms: number) => [...pending.values()].filter((timer) => timer.ms === ms).length,
    fire(ms: number) {
      for (const [id, timer] of [...pending]) {
        if (timer.ms !== ms) continue
        pending.delete(id)
        timer.callback()
      }
    },
  }
}

function harness(initial: readonly Run[], publishError?: Error) {
  const runs = initial.map((run) => ({ ...run }))
  const manager: DagStatusManager = {
    list: (sessionId) => sessionId !== "session-a" ? [] : runs.map(({ runId, status, createdAt, outstandingStop }) => ({ runId, status, createdAt, outstandingStop })),
    snapshot: (runId) => {
      const found = runs.find((run) => run.runId === runId)
      if (found === undefined) throw new Error(`unknown dag run "${runId}"`)
      return found
    },
  }
  const published: (readonly string[])[] = []
  const warnings: unknown[] = []
  const clock = fakeTimers()
  const feed = createWorkflowStatusFeed({
    manager,
    publish: async (sessionID, rows) => {
      expect(sessionID).toBe("session-a")
      published.push(rows)
      if (publishError !== undefined) throw publishError
    },
    warn: (error) => void warnings.push(error),
    timers: clock.timers,
  })
  return { runs, published, warnings, clock, feed }
}

function run(overrides: Partial<Run> = {}): Run {
  return {
    runId: "dag_1",
    name: "ship-it",
    status: "running",
    createdAt: "2026-12-18T00:00:00.000Z",
    nodes: [{ id: "a", state: "running" }],
    waves: [{ index: 0, nodeIds: ["a"] }],
    ...overrides,
  }
}

const RUNNING_ROW = "▶ ship-it running wave 1/1 0/1 done, 1 running"

describe("createWorkflowStatusFeed", () => {
  it("#given a burst of run changes #when the debounce fires #then the rows are published once", () => {
    // given
    const h = harness([run()])

    // when
    h.feed.changed("session-a")
    h.feed.changed("session-a")
    h.feed.changed("session-a")
    expect(h.clock.count(250)).toBe(1)
    h.clock.fire(250)

    // then
    expect(h.published).toEqual([[RUNNING_ROW]])
  })

  it("#given rows already sent #when a change leaves them the same #then nothing is published again", () => {
    // given
    const h = harness([run()])
    h.feed.changed("session-a")
    h.clock.fire(250)

    // when
    h.feed.changed("session-a")
    h.clock.fire(250)

    // then
    expect(h.published).toEqual([[RUNNING_ROW]])
  })

  for (const status of ["failed", "cancelled", "completed"]) {
    it(`#given a shown run #when it becomes ${status} #then an empty row list is published`, () => {
      // given
      const h = harness([run()])
      h.feed.changed("session-a")
      h.clock.fire(250)

      // when
      h.runs[0]!.status = status
      h.feed.changed("session-a")
      h.clock.fire(250)

      // then
      expect(h.published).toEqual([[RUNNING_ROW], []])
    })
  }

  it("#given a pending change #when the feed is disposed #then nothing is published and later changes are ignored", () => {
    // given
    const h = harness([run()])
    h.feed.changed("session-a")

    // when
    h.feed.dispose()
    h.clock.fire(250)
    h.feed.changed("session-a")

    // then
    expect(h.clock.count(250)).toBe(0)
    expect(h.published).toEqual([])
  })

  it("#given a paused run #when its header changes without a run event #then the one-second refresh publishes it and stops once no run needs it", () => {
    // given 멈춘 run이다. lease 주인이 없으므로 머리 줄은 paused이다
    const h = harness([run({ status: "paused", nodes: [{ id: "a", state: "pending" }] })])
    h.feed.changed("session-a")
    h.clock.fire(250)
    expect(h.published).toEqual([["· ship-it paused wave 1/1 0/1 done"]])
    expect(h.clock.count(1_000)).toBe(1)

    // when 사건 없이 살아 있는 프로세스가 lease를 가져간다
    h.runs[0]!.leaseHolderPid = process.pid
    h.clock.fire(1_000)

    // then
    expect(h.published.at(-1)).toEqual(["· ship-it resuming wave 1/1 0/1 done"])
    expect(h.clock.count(1_000)).toBe(1)

    // when 1초 갱신이 도는 동안의 변경은 두 번째 timer를 쌓지 않는다
    h.feed.changed("session-a")
    expect(h.clock.count(250)).toBe(0)

    // when run이 다시 실행 중이 된다
    h.runs[0]!.status = "running"
    h.runs[0]!.nodes = [{ id: "a", state: "running" }]
    h.clock.fire(1_000)

    // then 줄을 보내고 1초 갱신을 멈춘다
    expect(h.published.at(-1)).toEqual([RUNNING_ROW])
    expect(h.clock.count(1_000)).toBe(0)
  })

  it("#given a live run that owes a stop #when its rows are published #then the one-second refresh runs until the feed is disposed", () => {
    // given omo dag-status-ui.test.ts의 stop owed 머리 줄 fixture와 같은 run이다
    const h = harness([run({ status: "pending", outstandingStop: { liveTaskIds: ["st_1"] }, nodes: [{ id: "a", state: "pending" }] })])

    // when
    h.feed.changed("session-a")
    h.clock.fire(250)

    // then
    expect(h.published).toEqual([["◌ ship-it pending stop owed wave 1/1 0/1 done"]])
    expect(h.clock.count(1_000)).toBe(1)
    h.feed.dispose()
    expect(h.clock.count(1_000)).toBe(0)
  })

  it("#given a running run with no debt #when its rows are published #then no one-second refresh is scheduled", () => {
    // given
    const h = harness([run()])

    // when
    h.feed.changed("session-a")
    h.clock.fire(250)

    // then
    expect(h.clock.count(1_000)).toBe(0)
  })

  it("#given publish fails #when the debounce fires #then the failure is warned", async () => {
    // given
    const failure = new Error("rpc closed")
    const h = harness([run()], failure)

    // when
    h.feed.changed("session-a")
    h.clock.fire(250)
    await Promise.resolve()
    await Promise.resolve()

    // then
    expect(h.warnings).toEqual([failure])
  })
})
