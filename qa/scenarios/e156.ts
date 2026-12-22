import { mkdirSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { CONTINUATION_KIND, STEERING_REMINDER } from "../../src/ulw-execute/continuation.ts"
import { CONTINUATION_KIND as ULW_LOOP_KIND } from "../../src/ulw-loop/continuation.ts"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { children, onceTool, parentReported, reportOf } from "./e113.ts"
import { startPlan } from "./e144.ts"

// E156~E162는 ulw-execute 계속 진행(ulw-execute 이식 PR A)을 실제 opencode serve에서 본다. Boulder 파일과 계획은 QA 프로세스가 그 세션의
// 디렉터리(`.opencode-omo/`)에 쓴다(모델이 쓰는 경로는 PR B의 스킬 QA가 본다). 판정은 모델의 답이 아니라 세션 기록의 synthetic 메시지
// (`metadata.kind`, `metadata.goalID`), 사용자 메시지 텍스트, 서버 로그의 "continuation skipped" 이유로 한다.

/** 플러그인 옵션 `ulw_execute: false`이다(E162). */
export const E162_OPTIONS = { ulw_execute: false }

const ON_CONTINUE_REPLY = "Later, whenever a message asks you to continue the ulw-execute work plan, do not read or change any file and use no tools: " +
  "reply with the single word CONTINUED and end your turn."

type Work = { readonly status?: string; readonly sessionKey?: string; readonly plan?: string; readonly raw?: string }

/** 그 세션 디렉터리에 계획과 Boulder 파일을 쓴다. 기본은 이 세션의 `active` 작업과 최상위 checkbox 2개짜리 계획이다. */
function writeWork(host: QaHost, session: Session, name: string, work: Work = {}) {
  const root = join(host.env.work, ".opencode-omo")
  mkdirSync(join(root, "plans"), { recursive: true })
  writeFileSync(join(root, "plans", `${name}.md`), work.plan ?? `## TODOs\n- [ ] 1. ${name} first\n- [ ] 2. ${name} second\n`)
  const now = new Date().toISOString()
  writeFileSync(join(root, "boulder.json"), work.raw ?? JSON.stringify({
    schema_version: 2, active_work_id: name,
    works: { [name]: { work_id: name, active_plan: `.opencode-omo/plans/${name}.md`, plan_name: name,
      session_ids: [work.sessionKey ?? `opencode:${session.sessionID}`], status: work.status ?? "active", started_at: now, updated_at: now } },
  }))
}

function kindOf(message: SessionMessageInfo) {
  if (message.type !== "synthetic") return message.type
  if (message.metadata?.kind === CONTINUATION_KIND) return "exec"
  if (message.metadata?.kind === ULW_LOOP_KIND) return "ulw"
  if (typeof message.metadata?.goalID === "string") return "goal"
  if (message.text.includes("<background-result")) return "background"
  return "synthetic"
}

async function kinds(host: QaHost, session: Pick<Session, "sessionID">, label: string) {
  const messages = await host.transcript(session, label)
  const list = messages.map(kindOf)
  host.observations[`${label}Kinds`] = list
  return { messages, list }
}

/** 서버 로그의 "continuation skipped" 이유를 순서대로 돌려준다. */
export async function skipReasons(host: QaHost, label: string, marker = "omo-senpi ulw-execute-continuation skipped ") {
  const reasons = (await readFile(host.env.serverLog, "utf8")).split("\n").flatMap((line) => {
    const at = line.indexOf(marker)
    if (at < 0) return []
    try {
      return [JSON.parse(line.slice(at + marker.length)) as { readonly reason: string; readonly count?: number }]
    } catch {
      return []
    }
  })
  host.observations[label] = reasons
  return reasons
}

/** 플러그인 훅이 던진 오류(`safeHook`의 경고)가 서버 로그에 없다. */
async function noHookFailure(host: QaHost) {
  const log = await readFile(host.env.serverLog, "utf8")
  check(!log.includes("opencode-omo-plugin: hook or notification failed"), "the server log has a plugin hook failure")
}

// E156: 이 세션의 `active` Boulder 작업(최상위 checkbox 2개)이 있다. 턴이 끝나면 ulw-execute 계속 진행 synthetic 메시지가 하나 있고, 본문에
// 계획 경로, 남은 수, `opencode:<sessionID>`가 있다.
export async function e156(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  writeWork(host, session, "e156")
  await host.prompt(session, `Reply with the single word E156-OK and use no tools. ${ON_CONTINUE_REPLY}`)

  const { messages, list } = await kinds(host, session, "transcript")
  const continuations = messages.filter((message) => kindOf(message) === "exec")
  check(continuations.length >= 1, `no ulw-execute continuation arrived: ${JSON.stringify(list)}`)
  const text = continuations[0]!.type === "synthetic" ? continuations[0]!.text : ""
  host.observations.directive = text
  check(text.includes(join(host.env.work, ".opencode-omo", "plans", "e156.md")), "the directive lacks the plan path")
  check(text.includes("Remaining top-level checkboxes: 2 of 2"), "the directive lacks the remaining count")
  check(text.includes(`Your session id in boulder.json: opencode:${session.sessionID}`), "the directive lacks the opencode session key")
  check(text.includes(join(host.env.work, ".opencode-omo", "boulder.json")), "the directive lacks the .opencode-omo Boulder path")
  await noHookFailure(host)
}

// E157: 계속할 것이 없는 Boulder 상태 네 가지(completed, 다른 세션 키, checkbox 0개, 잘못된 JSON)에서는 계속 진행이 없고 서버 오류가 없다.
export async function e157(host: QaHost) {
  await host.plugin()
  const cases: ReadonlyArray<readonly [string, Work]> = [
    ["completed", { status: "completed" }],
    ["other-session", { sessionKey: "opencode:ses_other" }],
    ["no-checkbox", { plan: "## TODOs\nnothing to do yet\n" }],
    ["malformed", { raw: "not-json" }],
  ]
  const results: Record<string, unknown> = {}
  for (const [label, work] of cases) {
    const session = await host.createSession()
    writeWork(host, session, `e157-${label}`, work)
    const before = (await skipReasons(host, `${label}Before`)).length
    await host.prompt(session, "Reply with the single word E157-OK and use no tools.")
    const { list } = await kinds(host, session, label)
    const reasons = (await skipReasons(host, `${label}After`)).slice(before).map((item) => item.reason)
    results[label] = { list, reasons }
    check(!list.includes("exec"), `${label}: a ulw-execute continuation arrived: ${JSON.stringify(list)}`)
    check(reasons.includes("not-continuable"), `${label}: no not-continuable skip was logged: ${JSON.stringify(reasons)}`)
  }
  host.observations.results = results
  await noHookFailure(host)
}

// E158: 모델이 계획을 바꾸지 않으면 계속 진행은 한 번이고 다음 idle에 `stale-signature`로 멈춘다.
export async function e158(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  writeWork(host, session, "e158")
  await host.prompt(session, `Reply with the single word E158-OK and use no tools. ${ON_CONTINUE_REPLY}`)

  const { list } = await kinds(host, session, "transcript")
  check(list.filter((kind) => kind === "exec").length === 1, `an unchanged plan was not continued exactly once: ${JSON.stringify(list)}`)
  check((await skipReasons(host, "skips")).some((item) => item.reason === "stale-signature"), "no stale-signature skip was logged")
}

// E159: 실행 중에 온 사용자 프롬프트에만 `<omo-senpi-ulw-execute>` 블록이 붙는다. idle 때의 프롬프트는 그대로이다.
export async function e159(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  writeWork(host, session, "e159")
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: `Run the shell command \`sleep 20\` with your shell tool, then reply with the single word E159-FIRST. ${ON_CONTINUE_REPLY}` }, host.options)
  const running = await until(async () => tools(await host.transcript(session, "running"), "shell").some((part) => part.state.status === "running") ? true : undefined,
    60_000, host.options.signal)
  check(running === true, "the shell call did not start")
  await host.client.session.prompt({ sessionID: session.sessionID, text: "Also reply with the single word E159-STEERED." }, host.options)
  await host.idle(session)
  await host.prompt(session, "Reply with the single word E159-IDLE and use no tools.")

  const users = (await host.transcript(session, "transcript")).flatMap((message) => message.type === "user" ? [message.text] : [])
  host.observations.userTexts = users.map((text) => text.slice(0, 160) + (text.includes("<omo-senpi-ulw-execute>") ? " [+steering]" : ""))
  const first = users.find((text) => text.includes("E159-FIRST"))
  const steered = users.find((text) => text.includes("E159-STEERED"))
  const idle = users.find((text) => text.includes("E159-IDLE"))
  check(first !== undefined && steered !== undefined && idle !== undefined, `the three prompts are not in the transcript: ${JSON.stringify(users)}`)
  check(!first.includes("<omo-senpi-ulw-execute>"), "the first prompt (session idle) carries the steering block")
  check(steered.endsWith(`\n\n${STEERING_REMINDER}`), "the prompt sent while the session ran does not end with the steering block")
  check(!idle.includes("<omo-senpi-ulw-execute>"), "the idle prompt carries the steering block")
}

// E160: 같은 세션에 Boulder 작업, ulw-loop 계획, active goal이 모두 있다. goal 계속 진행과 ulw-execute 계속 진행이 따로 들어가고,
// ulw-loop 계속 진행은 없다(로그 이유 `boulder-continuation-active`).
export async function e160(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await startPlan(host, session.sessionID)
  writeWork(host, session, "e160")
  await host.prompt(session, onceTool("create_goal", { objective: "E160 continuation check" },
    "Then end your turn without any other tool call. Later, when messages ask you to continue the goal or the ulw-execute work plan, " +
    'do not read or change any file: call update_goal once with {"status":"complete"}, then end your turn without any other tool call.'))

  const { list } = await kinds(host, session, "transcript")
  const goalAt = list.indexOf("goal")
  check(goalAt >= 0, `no goal continuation arrived: ${JSON.stringify(list)}`)
  check(list[goalAt + 1] === "exec", `the ulw-execute continuation is not a separate message right after the goal continuation: ${JSON.stringify(list)}`)
  check(!list.includes("ulw"), `a ulw-loop continuation arrived over the Boulder work: ${JSON.stringify(list)}`)
  check((await skipReasons(host, "ulwLoopSkips", "omo-senpi ulw-loop continuation skipped ")).some((item) => item.reason === "boulder-continuation-active"),
    "no ulw-loop boulder-continuation-active skip was logged")
}

const SLEEPER = { category: "quick", run_in_background: true, task_summary: "e161 sleeper",
  prompt: "Run the shell command `sleep 25` with your shell tool, then reply with the single word E161-CHILD-DONE." }

// E161: 이 세션의 백그라운드 `task` 자식이 도는 동안 계속 진행이 없고(`task-children-running`), 자식의 보고로 부모가 깨어난 뒤 계속 진행이 있다.
export async function e161(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  writeWork(host, session, "e161")
  const cursor = feed.events.length
  await host.prompt(session, `Call the task tool exactly once with ${JSON.stringify(SLEEPER)}. Then end your turn without any other tool call. ${ON_CONTINUE_REPLY}`)
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await parentReported(host, session, cursor, (messages) => messages.some(reportOf(child.id, "E161-CHILD-DONE")))
  await host.idle(session)

  const { messages, list } = await kinds(host, session, "transcript")
  const reportAt = messages.findIndex(reportOf(child.id, "E161-CHILD-DONE"))
  const taskAt = messages.findIndex((message) => message.type === "assistant" && tools([message], "task").length > 0)
  check(taskAt >= 0 && reportAt > taskAt, `the transcript lacks the task call or the child report: ${JSON.stringify(list)}`)
  const between = list.slice(taskAt + 1, reportAt)
  const after = list.slice(reportAt + 1)
  host.observations.window = { between, after }
  check(!between.includes("exec"), `a continuation arrived while the child ran: ${JSON.stringify(between)}`)
  check(after.includes("exec"), `no continuation after the child report: ${JSON.stringify(after)}`)
  check((await skipReasons(host, "skips")).some((item) => item.reason === "task-children-running"), "no task-children-running skip was logged")
}

// E162: 플러그인 옵션 `ulw_execute: false`이면 E156 상태에서 계속 진행이 없고, 실행 중 프롬프트에 steering 블록이 없다.
export async function e162(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  writeWork(host, session, "e162")
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: `Run the shell command \`sleep 15\` with your shell tool, then reply with the single word E162-FIRST. ${ON_CONTINUE_REPLY}` }, host.options)
  const running = await until(async () => tools(await host.transcript(session, "running"), "shell").some((part) => part.state.status === "running") ? true : undefined,
    60_000, host.options.signal)
  check(running === true, "the shell call did not start")
  await host.client.session.prompt({ sessionID: session.sessionID, text: "Also reply with the single word E162-STEERED." }, host.options)
  await host.idle(session)

  const { messages, list } = await kinds(host, session, "transcript")
  check(!list.includes("exec"), `ulw_execute false still continued: ${JSON.stringify(list)}`)
  const steered = messages.flatMap((message) => message.type === "user" ? [message.text] : []).find((text) => text.includes("E162-STEERED"))
  check(steered !== undefined, "the steered prompt is not in the transcript")
  check(!steered.includes("<omo-senpi-ulw-execute>"), "the steering block was appended with ulw_execute false")
  check((await skipReasons(host, "skips")).length === 0, "the disabled hook still logged skip reasons")
}
