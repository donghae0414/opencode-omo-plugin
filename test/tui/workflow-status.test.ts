import { expect, test } from "bun:test"
import { WORKFLOW_FOLLOW_HEARTBEAT_MS, workflowRpc } from "../../src/rpc.ts"
import { createWorkflowFeed, workflowFooterLine, type WorkflowRepeat } from "../../src/tui/workflow-status.tsx"
import { createFakeTuiRpc } from "../helpers/fake-tui-rpc.ts"

/** 여기의 답은 모두 promise 사슬이다. event loop 한 바퀴면 끝난다. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))
const ROW = "▶ release audit running wave 1/2 0/3 done, 2 running"

function fixture() {
  const host = createFakeTuiRpc()
  const server = { rows: [ROW], calls: 0 }
  host.setRpcCall(async ({ rpcID, method }) => {
    if (rpcID !== workflowRpc.id || method !== "status") throw new Error(`unexpected ${rpcID}.${method}`)
    server.calls++
    return { output: { rows: server.rows } }
  })
  // 따라가기 heartbeat의 timer이다. 시험이 직접 부른다.
  const beats = new Map<number, { readonly callback: () => void; readonly ms: number }>()
  let nextBeat = 1
  const repeat: WorkflowRepeat = (callback, ms) => {
    const id = nextBeat++
    beats.set(id, { callback, ms })
    return () => void beats.delete(id)
  }
  const beat = () => { for (const { callback } of [...beats.values()]) callback() }
  const feed = createWorkflowFeed(host.context, () => {}, repeat)
  const shown: Array<readonly string[]> = []
  const follow = (sessionID = "s") => feed.follow(sessionID, (rows) => { shown.push(rows) })
  return { host, server, feed, shown, follow, beats, beat }
}

test("shows the session's live run rows once it is followed", async () => {
  // given
  const { follow, shown } = fixture()

  // when
  follow()
  await settled()

  // then
  expect(shown).toEqual([[ROW]])
})

test("shows pushed changes of the followed session and of no other, and clears when the run settles", async () => {
  // given
  const { host, follow, shown } = fixture()
  follow()
  await settled()

  // when
  await host.publishRpc(workflowRpc, "changed", { sessionID: "other", rows: ["▶ other run"] })
  await host.publishRpc(workflowRpc, "changed", { sessionID: "s", rows: [] })

  // then
  expect(shown).toEqual([[ROW], []])
})

test("shows nothing when the server has no workflow", async () => {
  // given
  const { host, follow, shown } = fixture()
  host.setRpcCall(() => Promise.reject({ type: "rpc.unavailable", message: "RPC is unavailable: opencode-omo-plugin-workflow" }))

  // when
  follow()
  await settled()

  // then
  expect(shown).toEqual([[]])
})

test("fetches again after the server reconnects", async () => {
  // given
  const { host, server, follow, shown } = fixture()
  follow()
  await settled()
  server.rows = []
  host.dropEventStream()

  // when
  host.emit("server.connected", { type: "server.connected", data: {} } as Parameters<typeof host.emit>[1])
  await settled()
  await host.publishRpc(workflowRpc, "changed", { sessionID: "s", rows: [ROW] })

  // then
  expect(shown).toEqual([[ROW], [], [ROW]])
})

test("calls status again on every heartbeat while the session is followed, and stops when it is no longer followed", async () => {
  // given
  const { follow, server, shown, beats, beat } = fixture()
  const unfollow = follow()
  await settled()
  expect([...beats.values()].map((entry) => entry.ms)).toEqual([WORKFLOW_FOLLOW_HEARTBEAT_MS])

  // when
  server.rows = ["· release audit paused wave 1/2 0/3 done"]
  beat()
  await settled()

  // then
  expect(server.calls).toBe(2)
  expect(shown).toEqual([[ROW], ["· release audit paused wave 1/2 0/3 done"]])

  // when
  unfollow()

  // then
  expect(beats.size).toBe(0)
})

test("the footer line is the first row (the most recently created run) with the count of the other live runs", () => {
  expect(workflowFooterLine([])).toBeUndefined()
  expect(workflowFooterLine([ROW])).toBe(ROW)
  expect(workflowFooterLine([ROW, "· b paused", "◌ c pending"])).toBe(`${ROW} +2 more`)
})
