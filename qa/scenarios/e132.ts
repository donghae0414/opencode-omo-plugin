import { sessionEvent } from "../lib/e2e-events.ts"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { reports, spawnedTaskId, taskRecord, toolRunning } from "./e124.ts"
import { children, once, parentReported, reportOf } from "./e113.ts"

// E132~E134는 P4(`/tasks`, `/task-kill`, task 기록 칸, omo `commands.ts`와 side panel AGENTS)를 실제 opencode serve에서 본다.
// 판정은 모델의 답이 아니라 명령 알림(플러그인 RPC `notice` 사건), 플러그인 `taskRpc`의 답과 사건, 세션 사건, task 기록 파일로 한다.

const TASK_RPC = "opencode-omo-plugin-task"
type Notice = { readonly sessionID: string; readonly title: string; readonly message: string; readonly variant: string; readonly kind?: string }

/** `/tasks <args>`를 명령 API로 실행하고, 그 세션의 `/tasks` 알림을 돌려준다. */
async function tasks(host: QaHost, session: Session, args: string, label: string): Promise<Notice> {
  const feed = await host.events()
  const cursor = feed.events.length
  await host.command(session, args, "tasks")
  const event = await feed.wait("rpc.opencode-omo-plugin.notice" as never, {
    after: cursor,
    match: (item: unknown) => (item as { data?: Notice }).data?.sessionID === session.sessionID && (item as { data?: Notice }).data?.title === "/tasks",
  }) as unknown as { readonly data: Notice }
  host.observations[label] = event.data
  return event.data
}

/** 플러그인 `taskRpc`를 TUI처럼 부른다. */
async function taskRpc(host: QaHost, session: Session, method: string, input: Readonly<Record<string, unknown>>, label: string) {
  const result = await host.client.rpc.call({ rpcID: TASK_RPC, method, location: { directory: session.directory }, input: { sessionID: session.sessionID, ...input } },
    host.options)
  const value: unknown = result.output
  check(isRecord(value), `invalid ${method} response`)
  host.observations[label] = value
  return value
}

const rowOf = (summary: string, id: string, status: string) =>
  new RegExp(`^${summary} \\(${id}\\) category:quick(\\(\\S+\\))? mode:\\S+ status:${status}( progress:.+)?$`)

// E132: `/tasks`는 이 세션의 task 자식을 omo 줄(이름 (id) 경로 mode status progress)로 패널 알림에 보인다. 끝나면 상태가 바뀐다.
// 자식이 없는 세션은 omo의 빈 목록 문장(다른 세션의 수 포함)을 toast로 보이고, `--all`은 모든 세션의 task를 보인다.
export async function e132(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  await host.prompt(session, once({ category: "quick", run_in_background: true, task_summary: "E132 sleeper", prompt:
    "Run the shell command `sleep 20` with your shell tool, then reply with the single word E132-DONE." }))
  const id = await spawnedTaskId(host, session)
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await toolRunning(host, child.id)

  const running = await tasks(host, session, "", "tasksRunning")
  check(running.kind === "tasks" && running.variant === "info", `the /tasks notice is not a tasks panel: ${JSON.stringify(running)}`)
  check(rowOf("E132 sleeper", id, "running").test(running.message), `the running row is ${JSON.stringify(running.message)}`)

  const other = await host.createSession()
  const empty = await tasks(host, other, "", "tasksEmpty")
  check(empty.kind === undefined, "the empty /tasks text is not a toast")
  const total = (await tasks(host, other, "--all", "tasksAll")).message.split("\n")
  check(total.some((row) => rowOf("E132 sleeper", id, "running").test(row)), "/tasks --all lacks the other session's task")
  check(empty.message === `No tasks in this session. /tasks --all lists every session's tasks (${total.length} in other sessions).`,
    `the empty /tasks text is ${JSON.stringify(empty.message)}`)

  await parentReported(host, session, 0, (messages) => messages.some(reportOf(child.id, "E132-DONE")))
  const done = await tasks(host, session, "", "tasksDone")
  check(rowOf("E132 sleeper", id, "completed").test(done.message), `the completed row is ${JSON.stringify(done.message)}`)
  check(done.message.endsWith("progress:E132-DONE"), "the completed row has no progress head")
}

// E133: `/task-kill`의 경로(TUI가 부르는 `cancellable`과 `cancel`)로 고른 자식이 서버에서 실제로 멈춘다. 자식 실행은 interrupted로 끝나고,
// 기록은 cancelled이고, 부모는 cancelled 보고 하나를 받고, 자식은 답을 끝내지 못한다. 그 뒤 선택지는 비고, 다른 세션은 이 task를 취소하지 못한다.
export async function e133(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  await host.prompt(session, once({ category: "quick", run_in_background: true, task_summary: "E133 sleeper", prompt:
    "Run the shell command `sleep 120` with your shell tool, then reply with the single word E133-LATE." }))
  const id = await spawnedTaskId(host, session)
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await toolRunning(host, child.id)

  const options = await taskRpc(host, session, "cancellable", {}, "cancellable")
  check(JSON.stringify(options.tasks) === JSON.stringify([{ taskId: id, title: `E133 sleeper (${id}) running` }]),
    `the /task-kill options are ${JSON.stringify(options.tasks)}`)
  const other = await host.createSession()
  const foreign = await taskRpc(host, other, "cancel", { taskId: id }, "foreignCancel")
  check(foreign.text === `No task found for "${id}".`, `another session's /task-kill answer is ${JSON.stringify(foreign.text)}`)
  check((await taskRecord(host, id)).status === "running", "another session's /task-kill changed the task")

  const cursor = feed.events.length
  const cancelled = await taskRpc(host, session, "cancel", { taskId: id }, "cancel")
  check(cancelled.text === `Cancelled ${id}.`, `the /task-kill answer is ${JSON.stringify(cancelled.text)}`)
  const ended = await feed.wait(["session.execution.interrupted", "session.execution.succeeded"], { after: cursor, match: sessionEvent(child.id) })
  check(ended.type === "session.execution.interrupted", `the child execution ended as ${ended.type}`)
  const record = await taskRecord(host, id)
  host.observations.record = { status: record.status, error_message: record.error_message }
  check(record.status === "cancelled" && record.error_message === "/task-kill", `the task record is ${JSON.stringify(host.observations.record)}`)
  await parentReported(host, session, cursor, (messages) => reports(messages, child.id).some((text) => text.includes('state="cancelled"')))
  const parent = await host.transcript(session, "parentAfterKill")
  check(reports(parent, child.id).filter((text) => text.includes('state="cancelled"')).length === 1, "the parent did not get one cancelled report")
  check(!reports(parent, child.id).some((text) => text.includes("E133-LATE")), "the killed child still finished its reply")
  const after = await taskRpc(host, session, "cancellable", {}, "cancellableAfter")
  check(Array.isArray(after.tasks) && after.tasks.length === 0, "the killed task is still cancellable")
}

// E134: task 기록 칸의 자료. `children`은 이 세션의 자식만 omo side panel 모양으로 주고, 기록이 바뀌면 그 세션에 `changed` 사건이 온다.
// 자식이 끝나면 finished와 끝난 시각이 있다. `output`은 자식의 전체 기록(`task_output` full 형식)이고 다른 세션에는 비어 있다.
export async function e134(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  const cursor = feed.events.length
  await host.prompt(session, once({ category: "quick", run_in_background: true, task_summary: "E134 reader", prompt:
    "Run the shell command `sleep 15` with your shell tool, then reply with the single word E134-DONE." }))
  const id = await spawnedTaskId(host, session)
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await feed.wait(`rpc.${TASK_RPC}.changed` as never, { after: cursor, match: (item: unknown) => (item as { data?: { sessionID?: string } }).data?.sessionID === session.sessionID })
  await toolRunning(host, child.id)

  const live = (await taskRpc(host, session, "children", {}, "childrenRunning")).children as Array<Readonly<Record<string, unknown>>>
  check(live.length === 1 && live[0]?.id === id && live[0]?.name === "E134 reader" && live[0]?.status === "running" && live[0]?.category === "quick",
    `the running children are ${JSON.stringify(live)}`)
  check(typeof live[0]?.startedAt === "number" && live[0]?.finishedAt === undefined, "the running child has no start or has an end")
  const other = await host.createSession()
  check(((await taskRpc(host, other, "children", {}, "childrenOther")).children as unknown[]).length === 0, "another session sees the child")

  await parentReported(host, session, 0, (messages) => messages.some(reportOf(child.id, "E134-DONE")))
  const done = (await taskRpc(host, session, "children", {}, "childrenDone")).children as Array<Readonly<Record<string, unknown>>>
  check(done[0]?.status === "finished" && typeof done[0]?.finishedAt === "number", `the finished child is ${JSON.stringify(done)}`)
  const output = await taskRpc(host, session, "output", { taskId: id }, "output")
  check(typeof output.text === "string" && output.text.split("\n").includes("assistant: E134-DONE") && output.truncated === false,
    `the child output is ${JSON.stringify(output)}`)
  check(output.text.split("\n").some((line) => /^tool: \S+$/.test(line)), "the child output has no tool line")
  const foreign = await taskRpc(host, other, "output", { taskId: id }, "outputOther")
  check(foreign.text === "" && foreign.truncated === false, "another session reads the child output")
}
