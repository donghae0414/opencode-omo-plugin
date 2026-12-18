import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import type { WorkflowStatus } from "../../src/rpc.ts"
import { node, nodePrompt, runEvents, waitForRun } from "./workflow-support.ts"

// E112: 살아 있는 run이 둘일 때 footer의 머리 run(오너 결정: 가장 최근에 만든 run). 먼저 만든 run(`E112 old`)에 새 run
// (`E112 new`)이 시작된 뒤 노드 사건이 와서 그 run의 updatedAt이 더 새로워져도, 서버가 보내는 workflow 줄의 첫 줄은 새 run이다.

type Event = { readonly type: string; readonly data?: Readonly<Record<string, unknown>> & { readonly sessionID?: string } }

const OLD = {
  key: "e112-old",
  name: "E112 old",
  nodes: [
    { id: "short", category: "quick", prompt: nodePrompt("Run the shell command `sleep 20` with your shell tool, then reply with the single word SHORT-DONE.") },
    { id: "after", category: "quick", dependsOn: ["short"], prompt: nodePrompt("Run the shell command `sleep 30` with your shell tool, then reply with the single word AFTER-DONE.") },
  ],
} as const
const NEW = {
  key: "e112-new",
  name: "E112 new",
  nodes: [
    { id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 90` with your shell tool, then reply with the single word LONG-DONE.") },
  ],
} as const
const START = `Call the workflow tool exactly twice, each time with action "start": first with this exact definition: ${JSON.stringify(OLD)}, then with this exact definition: ${JSON.stringify(NEW)}. Then end your turn without any other tool call.`
const WORKFLOW_RPC = "opencode-omo-plugin-workflow"
const NEW_ROW = "▶ E112 new running wave 1/1 0/1 done, 1 running"
const OLD_ROW_AFTER_EVENT = "▶ E112 old running wave 2/2 1/2 done, 1 running"

type TimedRecord = { readonly runId: string; readonly createdAt: string; readonly updatedAt: string }

export async function e112(host: QaHost) {
  await host.plugin()
  const feed = await host.events()
  const session = await host.createSession()
  const status = async (label: string) => {
    const result = await host.client.rpc.call({
      rpcID: WORKFLOW_RPC, method: "status", location: { directory: host.env.work }, input: { sessionID: session.sessionID },
    }, host.options)
    const rows = (result.output as WorkflowStatus).rows
    host.observations[`status:${label}`] = rows
    return rows
  }

  // given: run 두 개가 산다. 먼저 만든 run은 노드 short가 실행 중이고, 새 run은 노드 long이 실행 중이다.
  // 커서는 시작 전이다. 아래에서 기다리는 줄은 short가 끝난 뒤에만 있으므로, 관측이 늦어도 그 사건을 놓치지 않는다.
  const eventCursor = feed.events.length
  await host.prompt(session, START)
  const old = await waitForRun(host, "old running", (run) => run.runKey === OLD.key && node(run, "short").state === "running")
  const fresh = await waitForRun(host, "new running", (run) => run.runKey === NEW.key && node(run, "long").state === "running")
  check(Date.parse((fresh as unknown as TimedRecord).createdAt) > Date.parse((old as unknown as TimedRecord).createdAt),
    "the second run was not created after the first")

  // when: 새 run이 도는 동안 먼저 만든 run의 short가 끝나고 after가 시작한다(노드 사건).
  const advanced = await waitForRun(host, "old advanced", (run) => run.runId === old.runId &&
    node(run, "short").state === "completed" && node(run, "after").state === "running", 240_000)
  const newNow = (await waitForRun(host, "new still running", (run) => run.runId === fresh.runId)) as unknown as TimedRecord & { status: string }
  check(newNow.status === "running", `the new run is ${newNow.status}, not still running, when the old run advanced`)
  check(Date.parse((advanced as unknown as TimedRecord).updatedAt) > Date.parse(newNow.updatedAt),
    "the old run was not updated after the new run, so the case under test did not happen")
  const nodeEvents = (await runEvents(host, old.runId)).filter((event) => event.type.startsWith("dag.node.") &&
    Date.parse(String(event.at)) > Date.parse((fresh as unknown as TimedRecord).createdAt))
  host.observations.oldNodeEventsAfterNewRun = nodeEvents.map((event) => ({ type: event.type, nodeId: event.nodeId, at: event.at }))
  check(nodeEvents.length > 0, "the old run had no node event after the new run started")

  // then: 그 사건 뒤에 서버가 보낸 줄의 첫 줄은 새 run이고, 먼저 만든 run은 둘째 줄이다.
  const pushed = await feed.wait(`rpc.${WORKFLOW_RPC}.changed` as never, {
    after: eventCursor,
    match: (item: unknown) => {
      const data = (item as Event).data
      return data?.sessionID === session.sessionID && (data.rows as readonly string[]).includes(OLD_ROW_AFTER_EVENT)
    },
  }) as unknown as Event
  host.observations["changed:old advanced"] = pushed.data
  const pushedRows = pushed.data?.rows as readonly string[]
  check(JSON.stringify(pushedRows) === JSON.stringify([NEW_ROW, OLD_ROW_AFTER_EVENT]), `the pushed rows are ${JSON.stringify(pushedRows)}`)
  const rows = await status("old advanced")
  check(rows[0] === NEW_ROW, `the head row is ${JSON.stringify(rows[0])}, not the most recently created run`)
  check(rows.length === 2, `the rows are ${JSON.stringify(rows)}`)

  // 정리: 두 run을 끝낸다. 끝나면 줄이 사라진다.
  const settleCursor = feed.events.length
  await waitForRun(host, "both done", (run) => run.runId === fresh.runId && run.status === "completed", 360_000)
  await waitForRun(host, "old done", (run) => run.runId === old.runId && run.status === "completed", 360_000)
  await feed.wait(`rpc.${WORKFLOW_RPC}.changed` as never, {
    after: settleCursor,
    match: (item: unknown) => (item as Event).data?.sessionID === session.sessionID && ((item as Event).data?.rows as readonly string[]).length === 0,
  })
  check((await status("settled")).length === 0, "rows remain after both runs settled")
  await host.idle(session)
}
