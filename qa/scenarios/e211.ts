import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { TERMINAL_DAG_RUN_STATUSES } from "../../src/workflow/engine/dag/types.ts"
import { checkFinished, holdRecords, of, RESUME_TEXT, startWaiting } from "./e102.ts"
import { parentWaiting } from "./e107.ts"
import { nodePrompt, runEvents, runs, waitForRun, workflowSessions } from "./workflow-support.ts"

// E211~E212: 사용자 Stop의 두 경계(#40).

type Event = { readonly type: string; readonly data?: Readonly<Record<string, unknown>> & { readonly sessionID?: string } }

/** 한 세션의 실행과 inbox 사건 순서이다. 단위 시험의 사건 순서는 이 기록을 따른다. */
const sessionOrder = (events: readonly unknown[], sessionID: string) => events.filter(of(sessionID))
  .filter((event) => /^session\.(execution|inbox)\./.test((event as Event).type))
  .map((event) => {
    const { type, data } = event as Event
    return { type, ...(data?.["reason"] === undefined ? {} : { reason: data["reason"] }), ...(data?.["inboxID"] === undefined ? {} : { inboxID: data["inboxID"] }) }
  })

// E211: 사용자 Stop 바로 뒤의 Resume이다. interrupt API는 opencode가 중단을 받아들이면 바로 답한다. 부모의 `interrupted` 사건은 실행
// 정리가 끝난 뒤에 온다. 그 사이에 사람의 다음 메시지가 오면 그 메시지의 `prompt` 훅이 Stop 사건보다 먼저 불린다(실측 12~20ms).
// 그래도 그 메시지가 Resume이고 run은 끝나야 한다. E108처럼 부모가 `wait`를 실행하는 동안 멈추고, run이 멈추기를 기다리지 않고 바로 보낸다.
export async function e211(host: QaHost) {
  const { session, feed, running, nodeSession } = await startWaiting(host)
  await parentWaiting(host, session)
  const cursor = feed.events.length
  const answer = await host.env.request(`/api/session/${session.sessionID}/interrupt`, { method: "POST" }) as { readonly interrupted?: boolean }
  host.observations.interrupt = answer
  check(answer.interrupted === true, "the parent was not running when the user stopped it")
  await host.client.session.prompt({ sessionID: session.sessionID, text: RESUME_TEXT }, host.options)
  const done = await waitForRun(host, "done", (run) => run.runId === running.runId && run.status === "completed", 360_000)
    .catch((error: unknown) => error instanceof Error ? error : new Error(String(error)))
  const after = feed.events.slice(cursor)
  host.observations.parentOrder = sessionOrder(after, session.sessionID)
  // 경쟁이 일어났는지 본다: Resume 메시지가 부모의 Stop 사건보다 먼저 inbox에 들어갔다.
  const resumeAt = after.findIndex((event) => of(session.sessionID)(event) && (event as Event).type === "session.inbox.enqueued" &&
    JSON.stringify(event).includes(RESUME_TEXT))
  const stopAt = after.findIndex((event) => of(session.sessionID)(event) && (event as Event).type === "session.execution.interrupted" &&
    (event as Event).data?.["reason"] === "user")
  host.observations.raced = { resumeAt, stopAt }
  if (done instanceof Error) {
    const last = (await runs(host)).find((run) => run.runId === running.runId)
    host.observations.runAtTimeout = last && { status: last.status, nodes: last.nodes.map((item) => ({ id: item.id, state: item.state })) }
    host.observations.runEventsAtTimeout = (await runEvents(host, running.runId)).map((event) => ({ seq: event.seq, type: event.type, nodeId: event.nodeId }))
  }
  check(!(done instanceof Error), `the run is ${String((host.observations.runAtTimeout as { status?: string } | undefined)?.status)} after a Resume sent right after the Stop`)
  // 경쟁은 기계 속도에 달렸다. 경쟁이 없으면 이 실행은 #40을 재현하지 못한 것이고 제품 결함은 아니다.
  check(resumeAt >= 0 && stopAt > resumeAt,
    `race not reproduced (not a product defect): the Resume did not reach the parent before its Stop event (resumeAt ${resumeAt}, stopAt ${stopAt})`)
  await checkFinished(host, running.runId, nodeSession.id, done as Exclude<typeof done, Error>)
  await host.idle(session)
}

// E212: 노드가 부른 도구의 권한 요청을 사람이 거절한다. opencode는 그때 노드 세션을 스스로 `stop(user)`로 멈춘다(core
// `session/runner/step.ts`의 decline). 플러그인이 보낸 interrupt가 아니지만 사람의 Stop도 아니다. 노드 세션에는 사람이 입력할 곳이
// 없으므로 플러그인은 노드 세션에 사용자 Stop hold를 찍지 않는다(omo는 Stop 호출 안에서만 hold를 찍는다). 부모 run은 멈추지 않는다.
export const E212_CONFIG = { permissions: [{ action: "shell", resource: "*E212-ASK*", effect: "ask" }] }

const E212_DEFINITION = {
  key: "e212-deny",
  name: "E212 deny",
  nodes: [
    { id: "ask", category: "quick", prompt: nodePrompt("Run the shell command `echo E212-ASK` with your shell tool, then reply with the single word ASK-DONE.") },
  ],
} as const

/** E212의 기한이다. 노드 Stop 대기, run 대기, 권한 거절 루프가 모두 같은 기한에 멈춘다. */
const RUN_WAIT_MS = 240_000

export async function e212(host: QaHost) {
  const { session, feed, running, nodeSession } = await startWaiting(host, E212_DEFINITION, "ask")
  // 권한 요청은 사건 feed에 오지 않았다(실측: shell 호출은 `running`인데 `permission.asked`가 없음). 그래서 노드 세션의 권한 목록을 읽는다.
  // 사건이 없으므로 500ms마다 폴링한다. 노드가 다시 시도하면 권한을 다시 묻는다. run이 끝날 때까지 노드 세션의 모든 권한 요청을
  // 거절한다. 루프는 run 대기가 끝나면(성공, 실패, 기한 초과) 멈춘다. 루프 자체의 상한은 같은 기한이다.
  type Request = { readonly id: string; readonly action?: string; readonly resources?: readonly string[] }
  const replies: unknown[] = []
  const ended = new AbortController()
  const deadline = Date.now() + RUN_WAIT_MS
  const rejecting = (async () => {
    while (!ended.signal.aborted && Date.now() < deadline) {
      for (const item of await workflowSessions(host)) {
        const { data } = await host.env.request(`/api/session/${item.id}/permission`) as { readonly data: readonly Request[] }
        for (const request of data) {
          await host.env.request(`/api/session/${item.id}/permission/${request.id}/reply`, {
            method: "POST", body: JSON.stringify({ decision: "reject" }),
          })
          replies.push({ sessionID: item.id, requestID: request.id, action: request.action, resources: request.resources })
        }
      }
      await Bun.sleep(500)
    }
  })()
  rejecting.catch((error: unknown) => { host.observations.rejectError = String(error) })
  const done = await (async () => {
    // 노드가 멈추지 않으면 사건 대기는 끝나지 않는다. 그래서 같은 기한에 FAIL로 끝낸다.
    const late = AbortSignal.timeout(Math.max(0, deadline - Date.now()))
    const stopped = await Promise.race([
      feed.wait("session.execution.interrupted", { after: 0, match: of(nodeSession.id) }),
      new Promise<never>((_, reject) => late.addEventListener("abort", () =>
        reject(new Error("the node session was not interrupted in time")), { once: true })),
    ]) as unknown as Event
    host.observations.nodeInterrupted = stopped
    return { stopped, run: await waitForRun(host, "ended", (run) => run.runId === running.runId &&
      TERMINAL_DAG_RUN_STATUSES.has(run.status as never), Math.max(0, deadline - Date.now())) }
  })().finally(() => ended.abort())
  const { stopped } = done
  host.observations.replies = replies
  host.observations.run = { status: done.run.status, nodes: done.run.nodes.map((item) => ({ id: item.id, state: item.state })) }
  host.observations.nodeOrder = sessionOrder(feed.events, nodeSession.id)
  // hold는 노드의 `interrupted` 사건에서 찍힌다. run의 끝은 그 뒤에 온다(노드 결과 처리). 그래서 run이 끝난 뒤에 읽는다.
  const holds = holdRecords(host)
  host.observations.holds = Object.fromEntries(holds)
  // 실패한 노드를 본 부모는 일을 계속할 수 있다(실측: 부모 idle 대기가 제한 시간을 넘음). hold를 읽은 뒤에 부모를 멈추고 기다린다.
  await host.env.request(`/api/session/${session.sessionID}/interrupt`, { method: "POST" })
  await host.idle(session)
  check(replies.length > 0, "the node never asked for the shell permission")
  check(stopped.data?.["reason"] === "user", `the denied node session was interrupted for ${String(stopped.data?.["reason"])}`)
  const ledger = holds.get(nodeSession.id) as { readonly holds?: readonly { readonly kind?: string }[] } | undefined
  check(!(ledger?.holds ?? []).some((hold) => hold.kind === "session_hold"), "the denied node session got a user Stop hold")
  check(!(holds.get(session.sessionID) as { readonly holds?: readonly unknown[] } | undefined)?.holds?.length, "the parent got a hold")
}
