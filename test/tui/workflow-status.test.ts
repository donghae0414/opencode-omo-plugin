import { expect, test } from "bun:test"
import { WORKFLOW_FOLLOW_HEARTBEAT_MS, workflowRpc } from "../../src/rpc.ts"
import { createWorkflowFeed, workflowFooterLine, type WorkflowRepeat } from "../../src/tui/workflow-status.tsx"
import { createFakeTuiRpc } from "../helpers/fake-tui-rpc.ts"

/** 여기의 답은 모두 promise 사슬이다. event loop 한 바퀴면 끝난다. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))
const ROW = "▶ release audit running wave 1/2 0/3 done, 2 running"
const PAUSED = "· release audit paused wave 1/2 0/3 done"
// 클라이언트가 던지는 RPC 오류의 모양이다(opencode `packages/client/src/promise/rpc.ts`). 값은 실제 `opencode serve`에서 본 것이다.
const UNAVAILABLE = { type: "rpc.unavailable", message: "RPC is unavailable: opencode-omo-plugin-workflow" }
const INTERNAL = { type: "rpc.internal", message: "RPC call failed" }

function fixture() {
  const host = createFakeTuiRpc()
  // `failures`의 오류를 앞에서부터 하나씩 다음 `status` 호출의 답으로 던진다.
  const server = { rows: [ROW], calls: 0, failures: [] as unknown[] }
  host.setRpcCall(async ({ rpcID, method }) => {
    if (rpcID !== workflowRpc.id || method !== "status") throw new Error(`unexpected ${rpcID}.${method}`)
    server.calls++
    if (server.failures.length > 0) throw server.failures.shift()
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

test("shows nothing and calls status no more when the server has no workflow", async () => {
  // given
  const { server, follow, shown, beats } = fixture()
  server.failures = [UNAVAILABLE]

  // when
  follow()
  await settled()

  // then
  expect(shown).toEqual([[]])
  expect(beats.size).toBe(0)
})

test("brings the line of a paused run back with the heartbeat when the first status call fails for a transient reason", async () => {
  // given 멈춘 run은 run 사건이 없다. 줄은 status의 답으로만 온다
  const { server, follow, shown, beats, beat } = fixture()
  server.rows = [PAUSED]
  server.failures = [INTERNAL]
  follow()
  await settled()
  expect(shown).toEqual([[]])

  // when
  beat()
  await settled()

  // then
  expect(server.calls).toBe(2)
  expect(shown).toEqual([[], [PAUSED]])
  expect(beats.size).toBe(1)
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
  server.rows = [ROW]
  await host.publishRpc(workflowRpc, "changed", { sessionID: "s", rows: [ROW] })
  await settled()

  // then 빈 줄에서 줄로 바뀌면 status를 한 번 더 부른다
  expect(shown).toEqual([[ROW], [], [ROW], [ROW]])
})

test("keeps the shown line when the status call after a reconnect fails", async () => {
  // given
  const { host, server, follow, shown, beats } = fixture()
  follow()
  await settled()
  server.failures = [INTERNAL]

  // when
  host.emit("server.connected", { type: "server.connected", data: {} } as Parameters<typeof host.emit>[1])
  await settled()

  // then
  expect(server.calls).toBe(2)
  expect(shown).toEqual([[ROW]])
  expect(beats.size).toBe(1)
})

test("calls status again on every heartbeat while the session is followed, and stops when it is no longer followed", async () => {
  // given
  const { feed, follow, server, shown, beats, beat } = fixture()
  const unfollow = follow()
  await settled()
  expect([...beats.values()].map((entry) => entry.ms)).toEqual([WORKFLOW_FOLLOW_HEARTBEAT_MS])

  // when
  server.rows = [PAUSED]
  beat()
  await settled()

  // then
  expect(server.calls).toBe(2)
  expect(shown).toEqual([[ROW], [PAUSED]])

  // when
  unfollow()

  // then
  expect(beats.size).toBe(0)

  // when 다시 따라간 뒤 플러그인이 끝난다
  follow()
  await settled()
  expect(beats.size).toBe(1)
  feed.dispose()

  // then
  expect(beats.size).toBe(0)
})

test("makes no periodic status call while the session shows no run, and starts the heartbeat with a status call when a run line appears", async () => {
  // given workflow를 쓰지 않은 세션이다
  const { host, follow, server, shown, beats } = fixture()
  server.rows = []
  follow()
  await settled()
  expect(server.calls).toBe(1)
  expect(beats.size).toBe(0)

  // when run이 생기면 서버가 줄을 changed 사건으로 보낸다
  server.rows = [ROW]
  await host.publishRpc(workflowRpc, "changed", { sessionID: "s", rows: [ROW] })
  await settled()

  // then 바로 status를 불러 서버가 이 세션을 따라가게 하고 heartbeat를 시작한다
  expect(server.calls).toBe(2)
  expect(beats.size).toBe(1)
  expect(shown).toEqual([[], [ROW], [ROW]])

  // when 줄이 보이는 동안 다른 줄이 온다
  await host.publishRpc(workflowRpc, "changed", { sessionID: "s", rows: [PAUSED] })
  await settled()

  // then 줄만 바꾸고 status는 부르지 않는다
  expect(server.calls).toBe(2)
  expect(shown).toEqual([[], [ROW], [ROW], [PAUSED]])

  // when run이 끝나 줄이 빈다
  await host.publishRpc(workflowRpc, "changed", { sessionID: "s", rows: [] })

  // then
  expect(beats.size).toBe(0)
  expect(server.calls).toBe(2)
})

test("keeps the shown line when a heartbeat status call fails", async () => {
  // given
  const { server, follow, shown, beats, beat } = fixture()
  follow()
  await settled()
  server.failures = [UNAVAILABLE]

  // when
  beat()
  await settled()

  // then 살아 있는 run의 줄을 지우지 않고 다음 heartbeat에서 다시 부른다
  expect(shown).toEqual([[ROW]])
  expect(beats.size).toBe(1)
})

test("the footer line is the first row (the most recently created run) with the count of the other live runs", () => {
  expect(workflowFooterLine([])).toBeUndefined()
  expect(workflowFooterLine([ROW])).toBe(ROW)
  expect(workflowFooterLine([ROW, "· b paused", "◌ c pending"])).toBe(`${ROW} +2 more`)
})
