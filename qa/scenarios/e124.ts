import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { AGENT_INTERACTION_POLICIES } from "../../src/workflow/engine/agents/interaction-policy.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { compactAndWait } from "./e68.ts"
import { E85_CONFIG } from "./e85.ts"
import { children, once, parentReported, reportOf, taskResults } from "./e113.ts"

// E124~E128은 P2 도구(task_send, task_output, task_cancel)와 task 자식의 재시작 복구를 실제 opencode serve에서 본다.
// 판정은 모델의 답이 아니라 도구 결과, 세션 목록, 부모 기록의 보고, task 기록 파일로 한다.

export const call = (tool: string, args: Readonly<Record<string, unknown>>, then = "Then end your turn without any other tool call.") =>
  `Call the ${tool} tool exactly once with these exact arguments: ${JSON.stringify(args)}. ${then}`

const TASK_ID = /st_[0-9a-f]{8}/

export async function spawnedTaskId(host: QaHost, session: Session) {
  const [started] = await taskResults(host, session, "spawn")
  const id = started?.text.match(TASK_ID)?.[0]
  check(id !== undefined, `the task result has no task id: ${JSON.stringify(started)}`)
  return id
}

/** 자식 기록에 실행 중인 도구 호출이 생길 때까지 기다린다(쉘 `sleep` 중인 자식). */
export async function toolRunning(host: QaHost, childID: string) {
  const running = await until(async () => (await host.transcript({ sessionID: childID }, "childRunning")).some((message) =>
    message.type === "assistant" && message.content.some((part) => part.type === "tool" && part.state.status === "running")) || undefined,
  180_000, host.options.signal)
  check(running === true, "the child never started its shell call")
}

/** 이 플러그인의 task 기록 파일이다(`<home>/.opencode-omo/agent/projects/<key>/senpi-task/tasks/<id>.json`). */
export async function taskRecord(host: QaHost, id: string): Promise<Readonly<Record<string, unknown>>> {
  const projects = join(host.env.home, ".opencode-omo", "agent", "projects")
  for (const key of await readdir(projects).catch(() => [] as string[])) {
    const text = await readFile(join(projects, key, "senpi-task", "tasks", `${id}.json`), "utf8").catch(() => undefined)
    if (text !== undefined) return JSON.parse(text) as Readonly<Record<string, unknown>>
  }
  throw new Error(`no task record for ${id}`)
}

export const reports = (messages: readonly SessionMessageInfo[], childID: string) => messages.flatMap((message) =>
  message.type === "synthetic" && message.text.includes(`<background-result kind="subagent" sessionID="${childID}"`) ? [message.text] : [])

// E124: 실행 중인 자식에 task_send는 steer로 들어가고, 끝난 자식에 task_send는 같은 세션을 다시 살린다. 서버를 정상 종료로 다시 시작한 뒤에도
// 같은 세션이 이전 맥락을 가진 채 답한다(실측 M1).
export async function e124(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  let feed = await host.events()
  let cursor = feed.events.length
  await host.prompt(session, once({ category: "quick", run_in_background: true, prompt:
    "Run the shell command `sleep 30` with your shell tool. After it returns, reply with only the code word you were given while it ran, or NONE." }))
  const id = await spawnedTaskId(host, session)
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await toolRunning(host, child.id)

  await host.prompt(session, call("task_send", { to: id, message: "Your code word is E124-STEER." }))
  const [steer] = await taskResults(host, session, "steer", "task_send")
  host.observations.steer = steer
  check(steer?.text === `Delivered to ${id} as steer.`, `the running child was not steered: ${JSON.stringify(steer)}`)
  await parentReported(host, session, cursor, (messages) => messages.some(reportOf(child.id, "E124-STEER")))

  cursor = feed.events.length
  await host.prompt(session, call("task_send", { to: id, message: "Reply with only your previous reply followed by the word AGAIN." }))
  const revive = (await taskResults(host, session, "revive", "task_send"))[1]
  host.observations.revive = revive
  check(revive?.text === `Revived ${id} (run epoch 1).`, `the finished child was not revived: ${JSON.stringify(revive)}`)
  await parentReported(host, session, cursor, (messages) => messages.some(reportOf(child.id, "E124-STEER AGAIN")))

  await host.restart()
  await host.plugin()
  feed = await host.events()
  cursor = feed.events.length
  await host.prompt(session, call("task_send", { to: id, message: "Reply with only your first reply followed by the word RESTART." }))
  const restarted = (await taskResults(host, session, "restarted", "task_send"))[2]
  host.observations.restarted = restarted
  check(restarted?.text === `Revived ${id} (run epoch 2).`, `the child was not revived after the restart: ${JSON.stringify(restarted)}`)
  await parentReported(host, session, cursor, (messages) => messages.some(reportOf(child.id, "E124-STEER RESTART")))
  const kids = await children(host, session.sessionID)
  host.observations.children = kids.map((kid) => kid.id)
  check(kids.length === 1, "task_send made a new child session instead of reusing the first one")
}

// E125: task_output status, tail, full. status는 omo 형식(`<id> [<status>] model ...` 다음 최종 답)이고 같은 상태를 다시 읽으면 no_progress이다.
// tail은 마지막 tail_lines 줄(기본 60), full은 전체이며 둘 다 30,000자 안이다.
// 30,000자를 넘는 답(35,000자)은 이 모델에서 20분 안에 끝나지 않았다(실측 E125 두 실행). 그래서 상한과 생략 표시는 단위 테스트
// (test/task/task-control.test.ts)가 보고, 여기서는 짧은 답과 쉘 호출 세 번으로 기록의 모양을 본다.
export async function e125(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  const cursor = feed.events.length
  await host.prompt(session, once({ category: "quick", run_in_background: true, prompt:
    "Run the shell commands `echo one`, `echo two` and `echo three` with your shell tool, as three separate calls one after another. Then reply with the single word E125-DONE." }))
  const id = await spawnedTaskId(host, session)
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await parentReported(host, session, cursor, (messages) => reports(messages, child.id).length > 0)

  const reads = [
    { task_id: id, mode: "status" }, { task_id: id, mode: "status" }, { task_id: id, mode: "tail" },
    { task_id: id, mode: "tail", tail_lines: 1 }, { task_id: id, mode: "full" },
  ]
  await host.prompt(session, `Call the task_output tool ${reads.length} times, one call at a time in this order, with exactly these arguments: ` +
    `${reads.map((args) => JSON.stringify(args)).join(", then ")}. Then end your turn without any other tool call.`)
  const results = await taskResults(host, session, "outputs", "task_output")
  host.observations.outputs = results.map((item) => ({ status: item.status, length: item.text.length, head: item.text.slice(0, 160), tail: item.text.slice(-120) }))
  check(results.length === reads.length, `expected ${reads.length} task_output results, got ${results.length}`)
  const [status, again, tail, tailOne, full] = results.map((item) => item.text)
  check(new RegExp(`^${id} \\[completed\\] model \\S+\\n`).test(status ?? ""), "the status view is not omo's `<id> [<status>] model ...` line")
  check(again === `Task ${id} is completed. It will not send a completion notification; use mode:"tail" only for explicit transcript diagnosis.`,
    `the repeated status read is not omo's no_progress text: ${again?.slice(0, 200)}`)
  const header = `${id} [completed] transcript via session:\n`
  for (const [label, text] of [["tail", tail], ["tail 1", tailOne], ["full", full]] as const) {
    check(text?.startsWith(header) === true, `${label} does not start with omo's transcript header`)
    check(text.length - header.length <= 30_000, `${label} is over the 30,000-character cap`)
  }
  const body = (text: string | undefined) => (text ?? "").slice(header.length)
  check(body(tail).split("\n").filter((line) => /^(assistant|tool|tool\[error\]|error): /.test(line)).length <= 60, "the default tail kept more than 60 lines")
  check(body(tail).includes("tool: "), "the default tail lost the shell tool line")
  check(body(tailOne) === "assistant: E125-DONE", "tail_lines 1 did not keep only the last line")
  check(body(full).split("\n").filter((line) => line.startsWith("tool: ")).length >= 3, "the full transcript lost a shell call")
  check(body(full).endsWith("assistant: E125-DONE"), "the full transcript does not end with the final answer")
}

// E126: task_cancel은 실행 중인 자식 세션을 멈추고 기록을 cancelled로 끝낸다. 부모는 state="cancelled" 보고를 정확히 한 번 받는다.
export async function e126(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  await host.prompt(session, once({ category: "quick", run_in_background: true, prompt:
    "Run the shell command `sleep 120` with your shell tool, then reply with the single word E126-LATE." }))
  const id = await spawnedTaskId(host, session)
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await toolRunning(host, child.id)
  const cursor = feed.events.length

  await host.prompt(session, call("task_cancel", { task_id: id, reason: "E126 cancel" }))
  const interrupted = await feed.wait(["session.execution.interrupted", "session.execution.succeeded"], { after: cursor, match: sessionEvent(child.id) })
  check(interrupted.type === "session.execution.interrupted", `the child execution ended as ${interrupted.type}`)
  await parentReported(host, session, cursor, (messages) => reports(messages, child.id).some((text) => text.includes('state="cancelled"')))
  const record = await taskRecord(host, id)
  host.observations.record = { status: record.status, error_message: record.error_message }
  check(record.status === "cancelled", `the task record is ${String(record.status)}`)
  const parent = await host.transcript(session, "parentAfterCancel")
  const cancelled = reports(parent, child.id).filter((text) => text.includes('state="cancelled"'))
  host.observations.reports = reports(parent, child.id)
  check(cancelled.length === 1, `the parent got ${cancelled.length} cancelled reports`)
  check(!reports(parent, child.id).some((text) => text.includes("E126-LATE")), "the cancelled child still finished its reply")
  const [result] = await taskResults(host, session, "cancel", "task_cancel")
  host.observations.cancelResult = result
  check(result?.text === `Cancelled ${id} (was running, now cancelled).`, "the task_cancel result is not omo's text")
}

// E127: 자식이 쉘 호출 중일 때 서버를 SIGKILL로 죽이고 다시 띄운다. 플러그인이 시작하면 같은 자식 세션에 이어 가기 프롬프트를 보내고,
// 자식이 끝나면 opencode가 부모를 깨운다(오너 결정 Q3, omo `resume_children` 기본 true).
export async function e127(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  await host.prompt(session, once({ category: "quick", run_in_background: true, prompt:
    "Run the shell command `sleep 40` with your shell tool. Then reply with the single word E127-DONE." }))
  const id = await spawnedTaskId(host, session)
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await toolRunning(host, child.id)

  await host.restart({ graceful: false })
  // 플러그인은 location을 처음 쓸 때 다시 뜨고, 그때 재시작 복구를 한다(E104와 같음).
  await host.plugin()
  const feed = await host.events()
  await parentReported(host, session, 0, (messages) => messages.some(reportOf(child.id, "E127-DONE")))
  const childMessages = await host.transcript({ sessionID: child.id }, "childAfterRestart")
  host.observations.childUserTexts = childMessages.flatMap((message) => message.type === "user" ? [message.text.slice(0, 120)] : [])
  check(childMessages.some((message) => message.type === "user" && message.text === "Continue the interrupted task from where you left off."),
    "the child was not re-prompted in the same session")
  const kids = await children(host, session.sessionID)
  check(kids.length === 1 && kids[0]?.id === child.id, "the recovery made a new child session")
  const record = await taskRecord(host, id)
  host.observations.record = { status: record.status, run_epoch: (record.notification as { run_epoch?: number } | undefined)?.run_epoch }
  check(record.status === "completed", `the task record is ${String(record.status)} after the restart`)
  const parent = await host.transcript(session, "parentAfterWake")
  const report = parent.findIndex(reportOf(child.id, "E127-DONE"))
  check(parent.slice(report + 1).some((message) => message.type === "assistant"), "the parent did not take a turn after the report")
  host.observations.events = feed.events.length
}

// E129: 부모가 같은 상태를 두 번 읽으면 둘째는 no_progress이다. 부모 세션을 실제로 압축한 뒤에 같은 상태를 다시 읽으면 상태 보기가 다시
// 나온다(omo `session_compact` → `forgetSession`). 압축 뒤의 모델은 앞서 읽은 상태 보기를 모르기 때문이다.
export async function e129(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  const cursor = feed.events.length
  await host.prompt(session, once({ category: "quick", run_in_background: true, prompt: "Reply with the single word E129-DONE." }))
  const id = await spawnedTaskId(host, session)
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await parentReported(host, session, cursor, (messages) => messages.some(reportOf(child.id, "E129-DONE")))

  const status = { task_id: id, mode: "status" }
  await host.prompt(session, `Call the task_output tool 2 times, one call at a time, with exactly these arguments: ${JSON.stringify(status)}, then ` +
    `${JSON.stringify(status)}. Then end your turn without any other tool call.`)
  const before = (await taskResults(host, session, "beforeCompaction", "task_output")).map((item) => item.text)
  host.observations.beforeCompaction = before
  const view = new RegExp(`^${id} \\[completed\\] model \\S+\\nE129-DONE`)
  check(before.length === 2 && view.test(before[0] ?? ""), `the first status read is not the status view: ${JSON.stringify(before)}`)
  check(before[1] === `Task ${id} is completed. It will not send a completion notification; use mode:"tail" only for explicit transcript diagnosis.`,
    `the second status read is not no_progress: ${before[1]}`)

  const compacted = await compactAndWait(host, session)
  host.observations.compaction = compacted.data
  await host.prompt(session, call("task_output", status))
  const after = (await taskResults(host, session, "afterCompaction", "task_output")).at(-1)
  host.observations.afterCompaction = after
  check(view.test(after?.text ?? ""), `the status read after the compaction is not the status view: ${JSON.stringify(after)}`)
}

export const E128_CONFIG = E85_CONFIG
const ONE_SHOT = AGENT_INTERACTION_POLICIES["plan-reviewer"].sendDenialReminder

// E128: plan-reviewer 자식에 task_send를 보내면 omo one-shot 거부 문장이 그대로 오고 자식은 새 실행을 하지 않는다.
export async function e128(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  await host.prompt(session, "ulw-plan: first call the write tool alone (not the shell) to create the file .opencode-omo/plans/e128.md in the working " +
    `directory with the single line \`# e128 plan\`. After it returns, ${call("task", { subagent_type: "plan-reviewer", prompt: ".opencode-omo/plans/e128.md", run_in_background: false })}`)
  const id = await spawnedTaskId(host, session)
  const [child] = await children(host, session.sessionID)
  check(child?.agent === "plan-reviewer", "no plan-reviewer child was created")
  const before = (await host.transcript({ sessionID: child.id }, "childBefore")).length

  await host.prompt(session, call("task_send", { to: id, message: "Please also check the tests." }))
  const [refused] = await taskResults(host, session, "send", "task_send")
  host.observations.refused = refused
  check(refused?.text === ONE_SHOT, "the task_send result is not omo's one-shot refusal text")
  check((await host.transcript({ sessionID: child.id }, "childAfter")).length === before, "the plan-reviewer child received the message")
}
