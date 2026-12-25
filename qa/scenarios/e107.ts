import { check } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import type { Notice } from "../../src/goal/notice.ts"
import type { WorkflowStatus } from "../../src/rpc.ts"
import { until } from "./e36.ts"
import { node, nodePrompt, runEvents, startText, waitForRun } from "./workflow-support.ts"

// E107~E108: workflow 화면(omo `dag-commands.ts`, `dag-status-row-format.ts`, `dag-status-paused.ts`, 결정 Q7).
// E107은 `/dag` 명령의 텍스트와 패널 표시를, E108은 TUI footer가 읽는 workflow 줄을 실제 서버에서 본다.

type Event = { readonly type: string; readonly data?: Readonly<Record<string, unknown>> & { readonly sessionID?: string } }
type DagNotice = Notice & { readonly sessionID: string }

const E107_DEFINITION = {
  key: "e107-dag",
  name: "E107 dag",
  nodes: [
    { id: "a", category: "quick", prompt: nodePrompt("Reply with the single word A-DONE.") },
    { id: "b", category: "quick", prompt: nodePrompt("Reply with the single word B-DONE.") },
    { id: "c", category: "quick", dependsOn: ["a", "b"], prompt: nodePrompt("Reply with the single word C-DONE.") },
  ],
} as const

/** `/dag <args>`를 명령 API로 실행하고, 그 세션의 `/dag` 알림(플러그인 RPC `notice` 사건)을 돌려준다. */
async function dag(host: QaHost, session: Session, args: string): Promise<DagNotice> {
  const feed = await host.events()
  const cursor = feed.events.length
  await host.command(session, args, "dag")
  const event = await feed.wait("rpc.opencode-omo-plugin.notice" as never, {
    after: cursor,
    match: (item: unknown) => (item as Event).data?.sessionID === session.sessionID && (item as Event).data?.title === "/dag",
  }) as unknown as Event
  host.observations[`/dag ${args}`.trim()] = event.data
  return event.data as unknown as DagNotice
}

export async function e107(host: QaHost) {
  await host.plugin()
  const session = await host.createSession()
  await host.prompt(session, startText(E107_DEFINITION))
  const done = await waitForRun(host, "done", (run) => run.runKey === E107_DEFINITION.key && run.status === "completed")
  const runId = done.runId

  // 목록: omo `summaryRow`의 한 줄이고, TUI가 패널로 여는 `kind: "dag"` 알림이다.
  const list = await dag(host, session, "")
  check(list.kind === "dag" && list.variant === "info", `the list notice is ${JSON.stringify(list)}`)
  check(list.message === `E107 dag (${runId}) completed 3/3 done`, `the list is ${JSON.stringify(list.message)}`)

  // 상세: 머리 줄, wave 줄, 노드 줄(상태, route, 모델, 시간, 의존, critical 표시), critical path이다.
  const detail = await dag(host, session, runId)
  check(detail.kind === "dag" && detail.variant === "info", `the detail notice is ${JSON.stringify(detail)}`)
  const lines = detail.message.split("\n")
  check(lines[0] === `E107 dag (${runId}) completed 3 nodes, 2 waves`, `the header is ${JSON.stringify(lines[0])}`)
  check(JSON.stringify(lines.filter((line) => line.startsWith("wave "))) === JSON.stringify(["wave 1/2", "wave 2/2"]), "the wave headers differ")
  const row = (id: string) => lines.find((line) => line.startsWith(`  ${id} `))
  for (const id of ["a", "b"]) {
    check(/^ {2}[ab] completed category:quick model:\S+ \d+\.\ds( \*critical\*)?$/.test(row(id) ?? ""), `node ${id} row is ${JSON.stringify(row(id))}`)
  }
  check(/^ {2}c completed category:quick model:\S+ \d+\.\ds after a, b \*critical\*$/.test(row("c") ?? ""), `node c row is ${JSON.stringify(row("c"))}`)
  check(lines.some((line) => /^critical path: [ab] -> c$/.test(line)), "the critical path line is missing")
  check(node(done, "c").state === "completed", "c did not complete")

  // 없는 run id: 패널이 아니라 warning toast이다.
  const missing = await dag(host, session, "dag_nope")
  check(missing.kind === undefined && missing.variant === "warning" && missing.message === 'No dag run "dag_nope" in this session.',
    `the missing-run notice is ${JSON.stringify(missing)}`)
  await host.idle(session)
}

const E108_DEFINITION = {
  key: "e108-status",
  name: "E108 status",
  nodes: [
    { id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 30` with your shell tool, then reply with the single word LONG-DONE.") },
    { id: "after", category: "quick", dependsOn: ["long"], prompt: nodePrompt("Reply with the single word AFTER-DONE.") },
  ],
} as const
const WORKFLOW_RPC = "opencode-omo-plugin-workflow"

/** 부모가 `workflow` 도구의 `wait`를 실행하는 중이 될 때까지 기다린다. */
export async function parentWaiting(host: QaHost, session: Session) {
  // 모델은 `workflow`를 직접 부르거나 Code Mode `execute` 안에서 부른다(실측 E93). 두 경우의 실행 중인 `wait`를 본다.
  const waitCall = /action\\?"?\s*:\s*\\?"wait/
  const waiting = await until(async () => (await host.transcript(session, "parent calls")).some((message) => message.type === "assistant" &&
    message.content.some((part) => part.type === "tool" && (part.name === "workflow" || part.name === "execute") &&
      part.state.status === "running" && waitCall.test(JSON.stringify(part.state.input)))) || undefined, 120_000, host.options.signal)
  check(waiting, "the parent never waited on the run")
}

export async function e108(host: QaHost) {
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
  const changed = (after: number, label: string, match: (rows: readonly string[]) => boolean) =>
    feed.wait(`rpc.${WORKFLOW_RPC}.changed` as never, {
      after,
      match: (item: unknown) => {
        const data = (item as Event).data
        return data?.sessionID === session.sessionID && match(data.rows as readonly string[])
      },
    }).then((event) => {
      host.observations[`changed:${label}`] = (event as unknown as Event).data
      return event
    })

  // run 전: 줄이 없다.
  check((await status("before")).length === 0, "rows exist before any run")

  // 실행 중: 머리 줄 하나이고, 사건으로도 온다.
  const startCursor = feed.events.length
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: startText(E108_DEFINITION, "Then call the workflow tool once more with action \"wait\", that run_id and detach false. Then end your turn.") }, host.options)
  const running = await waitForRun(host, "running", (run) => run.runKey === E108_DEFINITION.key && node(run, "long").state === "running")
  const liveRow = "▶ E108 status running wave 1/2 0/2 done, 1 running"
  await changed(startCursor, "live", (rows) => rows.length === 1 && rows[0] === liveRow)
  const live = await status("live")
  check(live.length === 1 && live[0] === liveRow, `the live rows are ${JSON.stringify(live)}`)

  // 사용자 Stop(부모 interrupt): run은 paused이고 줄은 남는다. omo처럼 멈춘 run도 살아 있는 run이다.
  // E102처럼 부모가 `wait`(detach false)로 run을 기다리는 동안 멈춘다. `start` 호출 중의 interrupt는 곧 다시 이어 갔다(실측).
  await parentWaiting(host, session)
  const stopCursor = feed.events.length
  const answer = await host.env.request(`/api/session/${session.sessionID}/interrupt`, { method: "POST" }) as { readonly interrupted?: boolean }
  check(answer.interrupted === true, "the parent was not running when the user stopped it")
  const paused = await waitForRun(host, "paused", (run) => run.runId === running.runId && run.status === "paused")
  check((paused as { pause?: { reason?: string } }).pause?.reason === "user_stop", "the run did not pause for the user's Stop")
  await changed(stopCursor, "paused", (rows) => rows.length === 1 && rows[0]!.startsWith("· E108 status "))
  const pausedRows = await status("paused")
  check(pausedRows.length === 1 && pausedRows[0] === "· E108 status paused wave 1/2 0/2 done", `the paused rows are ${JSON.stringify(pausedRows)}`)
  await host.idle(session)

  // Resume(사람의 다음 메시지): run이 끝나면 줄이 사라지고, 빈 줄이 사건으로 온다.
  const resumeCursor = feed.events.length
  // 관측만 한다(검사 아님): Resume 뒤에 서버가 보낸 줄과 받은 시각, run 사건의 시각이다. lease claim(`run-acquisition.ts`)은 run 사건
  // 없이 checkpoint만 쓴다. 그래서 `resuming` 줄은 사건 없는 갱신(checkpoint 쓰기, 1초 갱신)으로 올 수 있다.
  const pushed: { readonly at: string; readonly rows: readonly string[] }[] = []
  const recording = (async () => {
    for (let cursor = resumeCursor; ;) {
      const event = await feed.wait(`rpc.${WORKFLOW_RPC}.changed` as never, { after: cursor,
        match: (item: unknown) => (item as Event).data?.sessionID === session.sessionID }) as unknown as Event
      cursor = feed.events.indexOf(event as never) + 1
      const rows = event.data?.rows as readonly string[]
      pushed.push({ at: new Date().toISOString(), rows })
      if (rows.length === 0) return
    }
  })()
  // 시나리오가 아래에서 실패하면 아무도 이 기록을 기다리지 않는다. 그때 feed를 닫으면 기다리던 wait가 거부되는데, 이 거부가
  // 처리되지 않은 거부로 남지 않게 한다. 성공 경로는 아래에서 `await recording`으로 거부를 그대로 받는다.
  recording.catch(() => undefined)
  await host.prompt(session, "The workflow run resumes on its own now. Reply with the single word OK and call no tools.")
  await waitForRun(host, "done", (run) => run.runId === running.runId && run.status === "completed", 360_000)
  await changed(resumeCursor, "settled", (rows) => rows.length === 0)
  await recording
  host.observations["changed:after resume"] = pushed
  host.observations["run events after resume"] = (await runEvents(host, running.runId))
    .filter((event) => Date.parse(String(event.at)) >= Date.parse(pushed[0]?.at ?? "") - 60_000)
    .map((event) => ({ type: event.type, at: event.at, ...(event.nodeId === undefined ? {} : { nodeId: event.nodeId }) }))
  check((await status("settled")).length === 0, "rows remain after the run settled")
  await host.idle(session)
}
