import { Database } from "bun:sqlite"
import { check } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { existsSync, watch } from "node:fs"
import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { dagRoot, node, nodePrompt, runEvents, runs, startText, waitForRun, workflowSessions, type RunRecord, type WorkflowDefinition } from "./workflow-support.ts"

// E102~E106: workflow 사용자 Stop/Resume(omo `dag-run-pause-source.ts`, `dag-runtime-pause-wiring.ts`).
// 사용자 Stop은 부모 세션의 interrupt(TUI Esc와 같은 API)이고, Resume은 부모 세션에 사람이 보내는 다음 메시지이다.

export const DEFINITION = {
  key: "e102-stop",
  name: "E102 stop",
  nodes: [
    { id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 30` with your shell tool, then reply with the single word LONG-DONE.") },
    { id: "after", category: "quick", dependsOn: ["long"], prompt: nodePrompt("Reply with the single word AFTER-DONE.") },
  ],
} as const
const RESUME_NODE_PROMPT = "Continue the interrupted task from where you left off."

type Event = { readonly type: string; readonly data?: { readonly sessionID?: string; readonly reason?: string } }
export const of = (sessionID: string) => (event: unknown) => (event as Event).data?.sessionID === sessionID

/** 부모가 run을 시작하고 기다리는 동안(`wait`, detach false) 노드 `nodeId`가 실행 중이 될 때까지 간다. */
export async function startWaiting(host: QaHost, definition: WorkflowDefinition = DEFINITION, nodeId = "long") {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: startText(definition, "Then call the workflow tool once more with action \"wait\", that run_id and detach false. Then end your turn.") }, host.options)
  const running = await waitForRun(host, "running", (run) => run.runKey === definition.key && node(run, nodeId).state === "running")
  const nodeSession = (await workflowSessions(host)).find((item) => item.metadata?.["nodeId"] === nodeId)
  check(nodeSession !== undefined, `the ${nodeId} node has no session`)
  return { session, feed, running, nodeSession }
}

/** 부모가 run을 시작하고 기다리는 동안(`wait`, detach false) 노드 long이 실행 중일 때 부모를 사용자 Stop으로 멈춘다. */
async function stopWhileWaiting(host: QaHost, definition: WorkflowDefinition = DEFINITION) {
  const { session, feed, running, nodeSession: longSession } = await startWaiting(host, definition)
  const cursor = feed.events.length
  const answer = await host.env.request(`/api/session/${session.sessionID}/interrupt`, { method: "POST" }) as { readonly interrupted?: boolean }
  host.observations.interrupt = answer
  check(answer.interrupted === true, "the parent was not running when the user stopped it")
  const paused = await waitForRun(host, "paused", (run) => run.runId === running.runId && run.status === "paused")
  // 멈춤의 두 신호를 기다린다: 노드 세션의 interrupt와, 부모에 기록만 하는 Stop 깨우기(synthetic, inbox에 들어감)이다.
  await feed.wait("session.execution.interrupted", { after: cursor, match: of(longSession.id) })
  await feed.wait("session.inbox.enqueued", { after: cursor, match: of(session.sessionID) })
  // 오너 결정: 사용자에게는 같은 문장을 바로 TUI toast로 보인다. 플러그인의 toast는 RPC `notice` 사건이다.
  host.observations.stopToast = await feed.wait("rpc.opencode-omo-plugin.notice", { after: cursor,
    match: (event) => of(session.sessionID)(event) && JSON.stringify(event).includes("paused by your Stop") })
  await host.idle(session)
  await host.idle({ sessionID: longSession.id })
  return { session, feed, cursor, runId: running.runId, longSessionID: longSession.id, paused }
}

async function checkStopped(host: QaHost, stopped: Awaited<ReturnType<typeof stopWhileWaiting>>) {
  const { feed, cursor, paused, session, longSessionID } = stopped
  // 실패한 시도도 원인을 볼 수 있게, 검사 전에 run 사건과 부모의 멈춤 기록(omo `PauseRegistry`)을 receipt에 남긴다.
  host.observations.stopEvents = (await runEvents(host, stopped.runId)).map((event) => ({ seq: event.seq, type: event.type, nodeId: event.nodeId, to: event.to, reason: event.reason }))
  const root = await dagRoot(host)
  if (root !== undefined) host.observations.registry = JSON.parse(await readFile(join(dirname(root), "pause", `${session.sessionID}.json`), "utf8").catch(() => "null"))
  check((paused as { pause?: { reason?: string } }).pause?.reason === "user_stop", `the run paused for ${JSON.stringify((paused as { pause?: unknown }).pause)}`)
  check(node(paused, "long").state === "paused", `long is ${node(paused, "long").state}`)
  check(node(paused, "after").taskId === undefined, "after started while the run was stopped")
  const after = feed.events.slice(cursor)
  const parentInterrupted = after.find((event) => of(session.sessionID)(event) && (event as Event).type === "session.execution.interrupted")
  const nodeInterrupted = after.find((event) => of(longSessionID)(event) && (event as Event).type === "session.execution.interrupted")
  host.observations.parentInterrupted = parentInterrupted
  host.observations.nodeInterrupted = nodeInterrupted
  check((parentInterrupted as Event | undefined)?.data?.reason === "user", "the parent was not interrupted by the user")
  check(nodeInterrupted !== undefined, "the long node's session was not interrupted")
  // `resume: false` synthetic은 다음 턴까지 부모 inbox에 남는다(실측: `session.inbox.enqueued`만 있고 기록에는 아직 없다).
  // senpi가 Stop 동안의 깨우기를 턴 없이 남겨 두는 것과 같다.
  const wake = after.find((event) => (event as Event).type === "session.inbox.enqueued" &&
    String((event as { data?: { inboxID?: string } }).data?.inboxID).startsWith(`msg_workflow_${stopped.runId}_`))
  host.observations.stopWake = wake
  check(wake !== undefined && JSON.stringify(wake).includes("paused by your Stop"), "the parent has no Stop wake")
  const parentTurns = feed.events.slice(cursor).filter((event) => of(session.sessionID)(event) && (event as Event).type === "session.execution.started")
  check(parentTurns.length === 0, "the Stop wake started a parent turn")
}

export const RESUME_TEXT = "The workflow run resumes on its own now. Reply with the single word OK and call no tools."

async function resumeAndFinish(host: QaHost, session: Session, runId: string, longSessionID: string) {
  await host.prompt(session, RESUME_TEXT)
  await checkFinished(host, runId, longSessionID, await waitForRun(host, "done", (run) => run.runId === runId && run.status === "completed", 360_000))
}

/** Resume 뒤에 끝난 run을 본다: 두 노드가 끝났고, long은 이어 가라는 프롬프트를 받았고, run은 user_stop으로 멈춘 뒤 다시 시작했다. */
export async function checkFinished(host: QaHost, runId: string, longSessionID: string, done: RunRecord) {
  check(node(done, "long").state === "completed" && node(done, "long").output?.includes("LONG-DONE"), "long did not finish after Resume")
  check(node(done, "after").state === "completed" && node(done, "after").output?.includes("AFTER-DONE"), "after did not run after Resume")
  const longMessages = await host.transcript({ sessionID: longSessionID }, "long-node")
  check(JSON.stringify(longMessages).includes(RESUME_NODE_PROMPT), "the long node was not told to continue")
  const events = await runEvents(host, runId)
  host.observations.events = events.map((event) => ({ seq: event.seq, type: event.type, nodeId: event.nodeId, reason: event.reason }))
  const paused = events.findIndex((event) => event.type === "dag.run.paused" && event.reason === "user_stop")
  const resumed = events.findIndex((event, index) => index > paused && event.type === "dag.run.resumed")
  check(paused >= 0 && resumed > paused, "the run did not pause for user_stop and then resume")
}

// E102: 사용자 Stop은 run을 user_stop으로 멈추고, 실행 중 노드를 멈추고, 다음 노드를 시작하지 않고, 부모를 턴으로 깨우지 않는다.
export async function e102(host: QaHost) {
  const stopped = await stopWhileWaiting(host)
  await checkStopped(host, stopped)
}

// E103: 부모에 보낸 사람의 다음 메시지가 Resume이다. 멈춘 노드는 자기 세션에서 이어 가고 run은 끝난다.
export async function e103(host: QaHost) {
  const stopped = await stopWhileWaiting(host)
  await checkStopped(host, stopped)
  await resumeAndFinish(host, stopped.session, stopped.runId, stopped.longSessionID)
}

// E104: 사용자 Stop으로 멈춘 run은 서버를 다시 시작해도 저절로 이어 가지 않는다. 다음 메시지가 Resume이다.
export async function e104(host: QaHost) {
  const stopped = await stopWhileWaiting(host)
  await checkStopped(host, stopped)
  await host.restart({ graceful: true })
  await host.plugin()
  const restored = await waitForRun(host, "restored", (run) => run.runId === stopped.runId)
  check(restored.status === "paused" && (restored as { pause?: { reason?: string } }).pause?.reason === "user_stop",
    `the run is ${restored.status} after the restart`)
  check(node(restored, "long").state === "paused", `long is ${node(restored, "long").state} after the restart`)
  await resumeAndFinish(host, stopped.session, stopped.runId, stopped.longSessionID)
}

// E105: Stop 뒤 Resume한 run이 부모가 쉬는 동안 끝나면, 완료 깨우기가 부모 턴을 시작한다. 부모가 run 끝을 아는 길은 이 깨우기뿐이다
// (결정 Q3). 사람의 입력은 Stop이 건 run 울타리도 풀어야 한다(senpi `releaseAll("input")`). 울타리가 남으면 깨우기는 inbox에만 남는다.
// 부모가 쉬는 동안 run이 끝나도록 long 노드를 E102보다 길게 둔다(부모는 Resume 뒤 약 12초에 쉰다). 셸 도구의 기본 제한 시간(120초)보다는 짧게 둔다.
// 고치기 전 첫 실측에서 부모 턴은 todo 계속 알림으로 run 끝까지 이어졌으므로, Resume 메시지가 열린 todo를 닫게 한다.
const E105_DEFINITION = {
  key: "e105-stop",
  name: "E105 stop",
  nodes: [
    { id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 50` with your shell tool, then reply with the single word LONG-DONE.") },
    { id: "after", category: "quick", dependsOn: ["long"], prompt: nodePrompt("Reply with the single word AFTER-DONE.") },
  ],
} as const

export async function e105(host: QaHost) {
  const stopped = await stopWhileWaiting(host, E105_DEFINITION)
  await checkStopped(host, stopped)
  const { session, feed, runId } = stopped
  // 부모는 Resume 메시지에 짧게 답하고 쉰다. 그 뒤에 run이 끝난다.
  await host.prompt(session, "The workflow run resumes on its own now. If you have open todo items, mark them all completed with the todo tool. Then reply with the single word OK and call no other tools.")
  const idle = feed.events.length
  const atIdle = (await runs(host)).find((run) => run.runId === runId)
  host.observations.runAtParentIdle = atIdle?.status
  check(atIdle !== undefined && atIdle.status !== "completed", "inconclusive: the run ended before the parent went idle")
  const done = await waitForRun(host, "done", (run) => run.runId === runId && run.status === "completed", 360_000).catch(async (error: unknown) => {
    // 끝나지 않은 run의 마지막 상태를 영수증에 남긴다.
    const last = (await runs(host)).find((run) => run.runId === runId)
    host.observations.runAtTimeout = last && { status: last.status, nodes: last.nodes.map((item) => ({ id: item.id, state: item.state, output: item.output })) }
    host.observations.runEventsAtTimeout = (await runEvents(host, runId)).map((event) => ({ seq: event.seq, type: event.type, nodeId: event.nodeId, to: event.to }))
    throw error
  })
  check(node(done, "after").state === "completed", "after did not run after Resume")
  const wake = await feed.wait("session.inbox.enqueued", { after: idle, match: (event) => of(session.sessionID)(event) &&
    String((event as { data?: { inboxID?: string } }).data?.inboxID).startsWith(`msg_workflow_${runId}_`) &&
    JSON.stringify(event).includes("completed") })
  host.observations.completionWake = wake
  const woken = feed.wait("session.execution.started", { after: feed.events.indexOf(wake), match: of(session.sessionID) })
  const deadline = new Promise<undefined>((resolve) => {
    AbortSignal.timeout(120_000).addEventListener("abort", () => resolve(undefined), { once: true })
  })
  const started = await Promise.race([woken, deadline])
  host.observations.parentTurnAfterWake = started ?? null
  host.observations.parentEventsAfterIdle = feed.events.slice(idle).filter(of(session.sessionID)).map((event) => (event as Event).type)
  check(started !== undefined, "the completion wake did not start a parent turn")
  await host.idle(session)
  // 오너 결정: 지운 세션은 Resume할 수 없으므로 플러그인이 hold 기록과 함께 그 세션의 멈춤 기록 파일도 지운다.
  const root = await dagRoot(host)
  check(root !== undefined, "the workflow store does not exist")
  const record = join(dirname(root), "pause", `${session.sessionID}.json`)
  check(existsSync(record), "the parent has no pause record before it is deleted")
  const deletedAt = feed.events.length
  await host.client.session.remove({ sessionID: session.sessionID }, host.options)
  await feed.wait("session.deleted", { after: deletedAt, match: of(session.sessionID) })
  host.observations.pauseRecordRemoved = await removed(record, 30_000)
  check(host.observations.pauseRecordRemoved === true, "the pause record outlived the deleted session")
}

// E106: 사용자 Stop으로 멈춘 run의 부모 세션을 지우면 플러그인이 그 run을 취소한다(오너 결정. omo는 부모 세션 삭제를 받지 않는다).
// 노드 세션의 hold 기록(`workflow-hold:<sessionID>`)도 남지 않는다. 서버를 다시 시작해도 run은 취소된 채로 남고 노드는 새 프롬프트를 받지 않는다.
// hold 기록은 opencode DB의 `kv` 테이블에서 읽는다(E88과 같은 네임스페이스).
const NAMESPACE = `plugin:${"opencode-omo-plugin".split("").map((char) => char.charCodeAt(0).toString(16).padStart(4, "0")).join("")}:`
const HOLD_PREFIX = "workflow-hold:"

function holdSessions(host: QaHost): string[] {
  return [...holdRecords(host).keys()]
}

/** 세션마다의 hold 기록(`session-holds.ts`의 기록, JSON)이다. */
export function holdRecords(host: QaHost): Map<string, unknown> {
  const db = new Database(String(host.env.env.OPENCODE_DB), { readonly: true })
  try {
    const rows = db.query("SELECT key, value FROM kv WHERE key >= ? AND key < ? ORDER BY key")
      .all(NAMESPACE + HOLD_PREFIX, `${NAMESPACE + HOLD_PREFIX}\uffff`) as { key: string; value: string }[]
    return new Map(rows.map((row) => [row.key.slice(NAMESPACE.length + HOLD_PREFIX.length), JSON.parse(row.value) as unknown]))
  } finally {
    db.close()
  }
}

export async function e106(host: QaHost) {
  const stopped = await stopWhileWaiting(host)
  await checkStopped(host, stopped)
  const { session, feed, runId, longSessionID } = stopped
  host.observations.holdsBeforeDelete = holdSessions(host)
  check(holdSessions(host).includes(longSessionID), "the stopped long node has no hold record")
  const deletedAt = feed.events.length
  await host.client.session.remove({ sessionID: session.sessionID }, host.options)
  await feed.wait("session.deleted", { after: deletedAt, match: of(session.sessionID) })
  const ended = await waitForRun(host, "cancelled", (run) => run.runId === runId && run.status === "cancelled", 60_000).catch(async () => undefined)
  const afterDelete = (await runs(host)).find((run) => run.runId === runId)
  host.observations.runAfterDelete = afterDelete && { status: afterDelete.status, nodes: afterDelete.nodes.map((item) => ({ id: item.id, state: item.state })) }
  check(ended !== undefined, `the run is ${afterDelete?.status} after its parent was deleted`)
  // 취소와 hold 기록 지우기는 같은 사건 처리에서 하고, 저장은 차례로 끝난다. 그래서 제한 시간 안에 기록이 비기를 기다린다.
  const cleared = await until(async () => holdSessions(host).length === 0 ? true : undefined, 30_000, host.options.signal)
  host.observations.holdsAfterDelete = holdSessions(host)
  check(cleared === true, `hold records remain after the parent was deleted: ${JSON.stringify(holdSessions(host))}`)
  const longBefore = (await host.transcript({ sessionID: longSessionID }, "long-before-restart")).length

  await host.restart({ graceful: true })
  await host.plugin()
  const restarted = (await runs(host)).find((run) => run.runId === runId)
  host.observations.runAfterRestart = restarted?.status
  check(restarted?.status === "cancelled", `the run is ${restarted?.status} after the restart`)
  host.observations.holdsAfterRestart = holdSessions(host)
  check(holdSessions(host).length === 0, "hold records came back after the restart")
  const longAfter = await host.transcript({ sessionID: longSessionID }, "long-after-restart")
  host.observations.longMessages = { before: longBefore, after: longAfter.length }
  check(longAfter.length === longBefore && !JSON.stringify(longAfter).includes(RESUME_NODE_PROMPT), "the long node got a prompt after its run was cancelled")
}

/** 파일이 지워질 때까지 그 디렉터리를 지켜본다. 시간 안에 지워지지 않으면 false이다. */
function removed(path: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const watcher = watch(dirname(path), () => {
      if (!existsSync(path)) finish(true)
    })
    const deadline = AbortSignal.timeout(ms)
    const finish = (value: boolean) => {
      watcher.close()
      resolve(value)
    }
    deadline.addEventListener("abort", () => finish(!existsSync(path)), { once: true })
    if (!existsSync(path)) finish(true)
  })
}
