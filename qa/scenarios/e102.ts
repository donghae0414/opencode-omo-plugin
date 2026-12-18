import { check } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { dagRoot, node, nodePrompt, runEvents, startText, waitForRun, workflowSessions } from "./workflow-support.ts"

// E102~E104: workflow 사용자 Stop/Resume(omo `dag-run-pause-source.ts`, `dag-runtime-pause-wiring.ts`).
// 사용자 Stop은 부모 세션의 interrupt(TUI Esc와 같은 API)이고, Resume은 부모 세션에 사람이 보내는 다음 메시지이다.

const DEFINITION = {
  key: "e102-stop",
  name: "E102 stop",
  nodes: [
    { id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 30` with your shell tool, then reply with the single word LONG-DONE.") },
    { id: "after", category: "quick", dependsOn: ["long"], prompt: nodePrompt("Reply with the single word AFTER-DONE.") },
  ],
} as const
const RESUME_NODE_PROMPT = "Continue the interrupted task from where you left off."

type Event = { readonly type: string; readonly data?: { readonly sessionID?: string; readonly reason?: string } }
const of = (sessionID: string) => (event: unknown) => (event as Event).data?.sessionID === sessionID

/** 부모가 run을 시작하고 기다리는 동안(`wait`, detach false) 노드 long이 실행 중일 때 부모를 사용자 Stop으로 멈춘다. */
async function stopWhileWaiting(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: startText(DEFINITION, "Then call the workflow tool once more with action \"wait\", that run_id and detach false. Then end your turn.") }, host.options)
  const running = await waitForRun(host, "running", (run) => run.runKey === DEFINITION.key && node(run, "long").state === "running")
  const longSession = (await workflowSessions(host)).find((item) => item.metadata?.["nodeId"] === "long")
  check(longSession !== undefined, "the long node has no session")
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

async function resumeAndFinish(host: QaHost, session: Session, runId: string, longSessionID: string) {
  await host.prompt(session, "The workflow run resumes on its own now. Reply with the single word OK and call no tools.")
  const done = await waitForRun(host, "done", (run) => run.runId === runId && run.status === "completed", 360_000)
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
