// omo packages/omo-senpi/src/components/task/dag-status-row-format.test.ts의 멈춘 run 머리 줄 시험과 dag-status-ui.test.ts의
// 머리 줄 개수, 끝난 run, 읽지 못한 snapshot 시험(oh-my-openagent 26b30fd7af)을 옮겼다. 노드 줄 시험은 노드 줄을 옮기지 않았으므로
// 옮기지 않았다(결정 Q7, footer 한 줄).
import { describe, expect, it } from "bun:test"
import { liveRunRows, runHeaderRow, type DagStatusManager, type DagStatusNode, type DagStatusRunSnapshot } from "../../src/workflow/status-rows.ts"

function node(overrides: DagStatusNode): DagStatusNode {
  return overrides
}

function snapshot(overrides: Partial<DagStatusRunSnapshot> & { runId: string }): DagStatusRunSnapshot {
  const nodes = overrides.nodes ?? []
  return {
    name: "ship-it",
    status: "running",
    waves: [{ index: 0, nodeIds: nodes.map((entry) => entry.id) }],
    ...overrides,
    nodes,
  }
}

const CREATED_AT = "2026-12-18T00:00:00.000Z"

// list는 받은 순서로 돌려준다. 실제 manager.list()의 `updatedAt` 내림차순(engine/dag/manager.ts)을 시험이 그 순서로 준다.
function fakeManager(
  runs: readonly (DagStatusRunSnapshot & { readonly createdAt?: string })[],
  sessionId = "session-a",
): DagStatusManager & { readonly snapshotCalls: string[] } {
  const snapshotCalls: string[] = []
  return {
    snapshotCalls,
    list: (parentSessionId) =>
      parentSessionId !== sessionId ? [] : runs.map((run) => ({ runId: run.runId, status: run.status, createdAt: run.createdAt ?? CREATED_AT })),
    snapshot: (runId, parentSessionId) => {
      snapshotCalls.push(runId)
      const found = runs.find((run) => run.runId === runId)
      if (found === undefined || parentSessionId !== sessionId) throw new Error(`unknown dag run "${runId}"`)
      return found
    },
  }
}

describe("runHeaderRow paused run header honesty", () => {
  const LIVE_PID = 4242
  const DEAD_PID = 4243
  const isProcessAlive = (pid: number): boolean => pid === LIVE_PID

  it("#given a paused run whose lease holder is alive #when rendering #then the header reads resuming under the neutral icon", () => {
    // given 세션 종료로 멈춘 run을 살아 있는 프로세스가 재개하려고 이미 가져갔다
    const nodes = [node({ id: "alpha", state: "running" })]

    // when
    const header = runHeaderRow(snapshot({ runId: "dag_1", status: "paused", leaseHolderPid: LIVE_PID, nodes }), isProcessAlive)

    // then 머리 줄은 paused라고 하지 않고 멈춤 아이콘을 쓰지 않는다
    expect(header).toBe("· ship-it resuming wave 1/1 0/1 done, 1 running")
  })

  it("#given a paused run with no live lease and running nodes #when rendering #then the header reads suspended with the active count", () => {
    // given 죽은 lease 주인 아래에 아직 running으로 적힌 노드 두 개
    const nodes = [
      node({ id: "alpha", state: "running" }),
      node({ id: "beta", state: "running" }),
      node({ id: "gamma", state: "completed" }),
    ]

    // when
    const header = runHeaderRow(snapshot({ runId: "dag_1", status: "paused", leaseHolderPid: DEAD_PID, nodes }), isProcessAlive)

    // then
    expect(header).toBe("· ship-it suspended · 2 active wave 1/1 1/3 done, 2 running")
  })

  it("#given a paused run with no live lease and no running nodes #when rendering #then the header still reads paused under the neutral icon", () => {
    // given 시작하지 않은 wave 위의 죽은 lease 주인
    const nodes = [node({ id: "alpha", state: "pending" }), node({ id: "beta", state: "blocked" })]

    // when
    const header = runHeaderRow(snapshot({ runId: "dag_1", status: "paused", leaseHolderPid: DEAD_PID, nodes }), isProcessAlive)

    // then
    expect(header).toBe("· ship-it paused wave 1/1 0/2 done")
  })
})

describe("liveRunRows", () => {
  const alive = () => false

  it("#given a run header #when rendering #then the header carries the node counts and the current wave", () => {
    // given
    const manager = fakeManager([
      snapshot({
        runId: "dag_1",
        nodes: [
          node({ id: "a", state: "completed" }),
          node({ id: "b", state: "running" }),
          node({ id: "c", state: "failed" }),
          node({ id: "d", state: "pending" }),
        ],
        waves: [{ index: 0, nodeIds: ["a"] }, { index: 1, nodeIds: ["b", "c"] }, { index: 2, nodeIds: ["d"] }],
      }),
    ])

    // when
    const rows = liveRunRows(manager, "session-a", alive)

    // then
    expect(rows).toEqual(["▶ ship-it running wave 2/3 1/4 done, 1 running, 1 failed"])
  })

  it("#given an older run updated after a newer run started #when rendering #then the most recently created run leads", () => {
    // given 오래된 run에 노드 사건이 와서 updatedAt 순 목록의 첫째이다
    const manager = fakeManager([
      { ...snapshot({ runId: "dag_old", name: "old", nodes: [node({ id: "a", state: "running" })] }), createdAt: "2026-12-18T00:00:00.000Z" },
      { ...snapshot({ runId: "dag_b", name: "new-b", nodes: [node({ id: "a", state: "pending" })] }), createdAt: "2026-12-18T00:01:00.000Z" },
      { ...snapshot({ runId: "dag_a", name: "new-a", nodes: [node({ id: "a", state: "pending" })] }), createdAt: "2026-12-18T00:01:00.000Z" },
    ])

    // when
    const rows = liveRunRows(manager, "session-a", alive)

    // then 만든 시각 내림차순이고, 같으면 runId 순이다
    expect(rows.map((row) => row.split(" ")[1])).toEqual(["new-a", "new-b", "old"])
  })

  it("#given a settled run that still owes a stop #when it is live #then the header says stop owed", () => {
    // given
    const manager = fakeManager([
      snapshot({ runId: "dag_1", status: "pending", outstandingStop: { liveTaskIds: ["st_1"] }, nodes: [node({ id: "a", state: "pending" })] }),
    ])

    // when / then
    expect(liveRunRows(manager, "session-a", alive)).toEqual(["◌ ship-it pending stop owed wave 1/1 0/1 done"])
  })

  it("#given every run terminal #when rendering #then no row remains", () => {
    // given
    const manager = fakeManager([
      snapshot({ runId: "dag_1", status: "completed", nodes: [node({ id: "a", state: "completed" })] }),
      snapshot({ runId: "dag_2", status: "failed", nodes: [node({ id: "a", state: "failed" })] }),
      snapshot({ runId: "dag_3", status: "cancelled", nodes: [node({ id: "a", state: "cancelled" })] }),
    ])

    // when / then
    expect(liveRunRows(manager, "session-a", alive)).toEqual([])
    expect(manager.snapshotCalls).toEqual([])
  })

  it("#given a run of another session #when rendering #then it is not shown", () => {
    // given
    const manager = fakeManager([snapshot({ runId: "dag_1", nodes: [node({ id: "a", state: "running" })] })], "session-b")

    // when / then
    expect(liveRunRows(manager, "session-a", alive)).toEqual([])
  })

  it("#given a run that disappears between list and snapshot #when rendering #then the run is skipped without throwing", () => {
    // given
    const manager = fakeManager([snapshot({ runId: "dag_1", nodes: [node({ id: "a", state: "running" })] })])
    const withGone: DagStatusManager = {
      list: (parentSessionId) => [...manager.list(parentSessionId), { runId: "dag_gone", status: "running", createdAt: CREATED_AT }],
      snapshot: manager.snapshot,
    }

    // when
    const rows = liveRunRows(withGone, "session-a", alive)

    // then
    expect(rows).toEqual(["▶ ship-it running wave 1/1 0/1 done, 1 running"])
  })

  it("#given a live run whose snapshot throws #when rendering #then a tracking row keeps the line instead of clearing it", () => {
    // given 실행 중인 run을 목록에 두지만 snapshot을 만들지 못하는 manager
    const manager: DagStatusManager = {
      list: () => [{ runId: "dag_x", status: "running", createdAt: CREATED_AT }, { runId: "dag_y", status: "paused", createdAt: CREATED_AT }],
      snapshot: () => {
        throw new Error("checkpoint unreadable")
      },
    }

    // when / then
    expect(liveRunRows(manager, "session-a", alive)).toEqual(["◌ tracking 2 dag runs"])
  })
})
