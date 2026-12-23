import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { CONTINUATION_KIND as EXECUTE_KIND } from "../../src/ulw-execute/continuation.ts"
import { CONTINUATION_KIND, STEERING_REMINDER } from "../../src/ulw-loop/continuation.ts"
import { createAgentToolkit } from "../../src/ulw-loop/engine/sdk.js"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { envelopes } from "./e138.ts"
import { until } from "./e36.ts"
import { children, onceTool, parentReported, reportOf } from "./e113.ts"

// E144~E151(E149 제외)은 ulw-loop 계속 진행(PR B)을 실제 opencode serve에서 본다. 계획은 QA 프로세스가 엔진으로 그 세션의 디렉터리에
// 만든다(모델이 만드는 경로는 E138이 본다). 판정은 모델의 답이 아니라 세션 기록의 synthetic 메시지(`metadata.kind`, `metadata.goalID`),
// 서버 로그의 "continuation skipped" 이유, footer RPC(`opencode-omo-plugin-ulw-loop`)의 답과 사건으로 한다. E149는 qa/tui-ulw-loop.ts이다.

const ULW_RPC = "opencode-omo-plugin-ulw-loop"
export const ON_CONTINUE_STATUS = 'Later, whenever a message asks you to continue the active ulw-loop run, call the ulw_loop tool exactly once with {"operation":"status"} and then end your turn without any other tool call.'

const toolkit = (host: QaHost, sessionID: string) => createAgentToolkit({ cwd: host.env.work, sessionId: sessionID, surface: "omo-senpi" })

/** 엔진으로 계획을 만들고 첫 목표를 시작한다. 시작한 목표의 id를 돌려준다. */
export async function startPlan(host: QaHost, sessionID: string, brief = "- a") {
  const created = await toolkit(host, sessionID).dispatch({ operation: "create-goals", args: { brief } })
  check(created.ok, `create-goals failed: ${JSON.stringify(created)}`)
  const started = await toolkit(host, sessionID).dispatch({ operation: "complete-goals", args: {} })
  const goal = started.ok ? (started.result as { readonly goal?: { readonly id?: string } }).goal?.id : undefined
  check(typeof goal === "string", `complete-goals did not start a goal: ${JSON.stringify(started)}`)
  return goal
}

const fill = (value: unknown): unknown => typeof value === "string" ? value.replace(/<replace:([^>]+)>/g, (_match, what: string) => `QA ${what}`)
  : Array.isArray(value) ? value.map(fill)
  : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item)])) : value

type Criterion = { readonly id: string }
type GateTemplate = {
  readonly manualQa: { readonly surfaceEvidence: { criterionRef: string }[]; readonly adversarialCases: { criterionRef: string; id: string }[];
    readonly artifactRefs: { readonly path: string }[] }
  readonly gateReview: { readonly reportPath: string }
  readonly criteriaCoverage: { totalCriteria: number; passCount: number }
}

/**
 * 이 세션 계획의 활성 목표(마지막 목표)를 엔진의 규칙대로 complete로 끝낸다. 기준마다 pass 증거를 남기고, checkpoint 템플릿을 채운 최종
 * quality gate와 실제 artifact 파일을 준다. 그러면 계획의 `aggregateCompletion`이 complete가 된다(QA 전 엔진 실측).
 */
export async function completePlan(host: QaHost, sessionID: string) {
  const engine = toolkit(host, sessionID)
  const status = await engine.status()
  check(status.ok, `status failed: ${JSON.stringify(status)}`)
  const plan = status.result.plan
  const goal = plan.goals.find((item) => item.id === plan.activeGoalId)
  check(goal !== undefined, "the plan has no active goal")
  const ids = (goal.successCriteria as readonly Criterion[]).map((criterion) => criterion.id)
  for (const criterionId of ids) {
    const recorded = await engine.dispatch({ operation: "record-evidence", args: { goalId: goal.id, criterionId, status: "pass", evidence: `QA ${criterionId} proof` } })
    check(recorded.ok, `record-evidence failed: ${JSON.stringify(recorded)}`)
  }
  const template = await engine.dispatch({ operation: "checkpoint", args: { goalId: goal.id, status: "complete", printTemplate: true } })
  check(template.ok, `checkpoint template failed: ${JSON.stringify(template)}`)
  const result = template.result as { readonly qualityGateTemplate: unknown; readonly codexGoalTemplate: unknown }
  const gate = fill(result.qualityGateTemplate) as GateTemplate
  for (const surface of gate.manualQa.surfaceEvidence) surface.criterionRef = ids[0]!
  for (const adversarial of gate.manualQa.adversarialCases) Object.assign(adversarial, { criterionRef: ids[0]!, id: "adv-1" })
  gate.criteriaCoverage.totalCriteria = ids.length
  gate.criteriaCoverage.passCount = ids.length
  for (const path of [...gate.manualQa.artifactRefs.map((artifact) => artifact.path), gate.gateReview.reportPath]) {
    mkdirSync(join(host.env.work, path, ".."), { recursive: true })
    writeFileSync(join(host.env.work, path), "QA artifact\n")
  }
  const done = await engine.dispatch({ operation: "checkpoint", args: { goalId: goal.id, status: "complete", evidence: "QA done",
    qualityGateJson: JSON.stringify(gate), codexGoalJson: JSON.stringify(result.codexGoalTemplate) } })
  check(done.ok, `checkpoint complete failed: ${JSON.stringify(done)}`)
  const after = await engine.status()
  check(after.ok && (after.result.plan as { readonly aggregateCompletion?: { readonly status?: string } }).aggregateCompletion?.status === "complete",
    "the plan is not complete after the final checkpoint")
}

/** 이 플러그인이 넣은 synthetic 메시지의 종류이다. 다른 메시지는 그 type이다. */
function kindOf(message: SessionMessageInfo) {
  if (message.type !== "synthetic") return message.type
  if (message.metadata?.kind === CONTINUATION_KIND) return "ulw"
  if (typeof message.metadata?.goalID === "string") return "goal"
  if (message.metadata?.kind === "todo-owed") return "todo"
  if (message.text.includes("<background-result")) return "background"
  return "synthetic"
}

export async function kinds(host: QaHost, session: Pick<Session, "sessionID">, label: string) {
  const messages = await host.transcript(session, label)
  const list = messages.map(kindOf)
  host.observations[`${label}Kinds`] = list
  return { messages, list }
}

/** 서버 로그의 ulw-loop "continuation skipped" 이유를 순서대로 돌려준다(`src/ulw-loop/continuation.ts`의 `skipped`). */
async function skipReasons(host: QaHost, label: string) {
  const marker = "omo-senpi ulw-loop continuation skipped "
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

/** footer RPC `status`의 답이다. 등록되지 않았으면(`ulw_loop: false`) 오류 문장이다. */
async function footer({ sessionID, directory }: Session, host: QaHost, label: string) {
  const outcome = await host.client.rpc.call({ rpcID: ULW_RPC, method: "status", location: { directory }, input: { sessionID } }, host.options).then(
    (result) => ({ active: (result.output as { readonly active: boolean }).active }),
    (error: unknown) => ({ error: error instanceof Error ? error.message : JSON.stringify(error) }),
  )
  host.observations[label] = outcome
  return outcome
}

/** 연결된 이벤트 스트림에 온 footer `changed` 사건의 `active` 값이다. */
function footerChanges(host: QaHost, sessionID: string, label: string) {
  const values = host.streams.flatMap((stream) => stream.events).flatMap((event) => {
    const data = (event as { readonly data?: unknown }).data as { readonly sessionID?: string; readonly active?: boolean } | undefined
    return event.type === `rpc.${ULW_RPC}.changed` && data?.sessionID === sessionID ? [data.active] : []
  })
  host.observations[label] = values
  return values
}

/** 플러그인 옵션을 바꾸고 서버를 다시 시작한다(E142와 같은 방법). */
async function restartWithOptions(host: QaHost, options: Readonly<Record<string, unknown>>) {
  const file = join(host.env.root, "config", "opencode", "opencode.json")
  const base = JSON.parse(readFileSync(file, "utf8")) as { readonly plugins: readonly unknown[] }
  const changed = { ...base, plugins: base.plugins.map((entry) => typeof entry === "string" && !entry.startsWith("-") ? { package: entry, options } : entry) }
  await host.restart({ afterStop: () => writeFileSync(file, JSON.stringify(changed)) })
  await host.plugin()
}

// E144: 계획과 goal이 모두 활성이다. 턴이 끝나면 goal 계속 진행과 ulw-loop 계속 진행이 따로 들어간다(오너 결정 Q1). 조사의 위험 S1(같은 idle의
// synthetic 두 개가 한 턴으로 합쳐지고 모델이 마지막 메시지에만 답함)을 다시 본다: 두 메시지 뒤에 모델이 무엇을 불렀는지 기록한다.
export async function e144(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await startPlan(host, session.sessionID)

  await host.prompt(session, onceTool("create_goal", { objective: "E144 continuation check" },
    'Then end your turn without any other tool call. Later, when messages ask you to continue the goal or the active ulw-loop run, ' +
    'call the ulw_loop tool once with {"operation":"status"}, then call update_goal once with {"status":"complete"}, then end your turn.'))

  const { messages, list } = await kinds(host, session, "transcript")
  const goalAt = list.indexOf("goal")
  check(goalAt >= 0, `no goal continuation arrived: ${JSON.stringify(list)}`)
  check(list[goalAt + 1] === "ulw", `the ulw-loop continuation is not a separate message right after the goal continuation: ${JSON.stringify(list)}`)
  const after = messages.slice(goalAt + 2)
  const called = tools(after, "ulw_loop").length + tools(after, "execute").filter((part) => JSON.stringify(part.state.input ?? "").includes("ulw_loop")).length
  host.observations.s1 = { bothDelivered: true, assistantRepliesBetween: 0, ulwStatusCalledAfter: called, updateGoalCalledAfter: tools(after, "update_goal").length }
  check(list.filter((kind) => kind === "ulw").length === 1, `more than one ulw-loop continuation: ${JSON.stringify(list)}`)
}

// E145: 범위 없는 `.opencode-omo/ulw-loop/goals.json`만 있으면 계속 진행하지 않는다(C8). `ulw_loop: false`이면 이 세션의 활성 계획이 있어도
// 계속 진행하지 않고 footer RPC가 없고, `ulw_loop` 도구는 그대로 쓸 수 있다(omo `omo-senpi-ulw-loop-disabled`).
export async function e145(host: QaHost) {
  const unscoped = await host.createSession()
  await host.plugin()
  // 엔진은 세션 id를 요구한다. 그래서 다른 id로 만든 활성 계획을 범위 없는 자리(`.opencode-omo/ulw-loop/goals.json`)로 옮긴다.
  const planRoot = join(host.env.work, ".opencode-omo", "ulw-loop")
  await startPlan(host, "e145-template")
  copyFileSync(join(planRoot, "e145-template", "goals.json"), join(planRoot, "goals.json"))
  rmSync(join(planRoot, "e145-template"), { recursive: true })

  await host.prompt(unscoped, "Reply with the single word E145-OK and use no tools.")
  const first = await kinds(host, unscoped, "unscoped")
  check(!first.list.includes("ulw"), `an unscoped plan was continued: ${JSON.stringify(first.list)}`)
  const unscopedFooter = await footer(unscoped, host, "unscopedFooter")
  check("active" in unscopedFooter && !unscopedFooter.active, `the footer is not inactive for an unscoped plan: ${JSON.stringify(unscopedFooter)}`)
  check((await skipReasons(host, "unscopedSkips")).some((item) => item.reason === "inactive"), "the idle hook did not report the session as inactive")

  await restartWithOptions(host, { ulw_loop: false })
  const disabled = await host.createSession()
  await startPlan(host, disabled.sessionID)
  await host.prompt(disabled, onceTool("ulw_loop", { operation: "status" }))
  const second = await kinds(host, disabled, "disabled")
  check(!second.list.includes("ulw"), `ulw_loop false still continued: ${JSON.stringify(second.list)}`)
  const footerOff = await footer(disabled, host, "disabledFooter")
  check("error" in footerOff, `the footer RPC answered with ulw_loop false: ${JSON.stringify(footerOff)}`)
  // 모델은 도구를 직접 부르거나 Code Mode `execute` 프로그램으로 부른다(실측: 첫 E145 실행은 `execute`였다). 둘 다 같은 envelope이다.
  const status = (await envelopes(host, disabled, "disabledTool")).filter((envelope) => envelope.operation === "status").at(-1)
  check(status?.ok === true && status.result?.binding?.sessionId === disabled.sessionID,
    `the ulw_loop tool did not answer for the session with ulw_loop false: ${JSON.stringify(status)?.slice(0, 600)}`)
}

// E146: 상태가 바뀌지 않으면 한 번 계속 진행하고 같은 상태로 멈춘다. 상태가 바뀌면 연속 8번에서 멈춘다(C9).
export async function e146(host: QaHost) {
  const stale = await host.createSession()
  await host.plugin()
  await startPlan(host, stale.sessionID)
  await host.prompt(stale, `Reply with the single word E146-OK and use no tools. ${ON_CONTINUE_STATUS}`)
  const first = await kinds(host, stale, "stale")
  check(first.list.filter((kind) => kind === "ulw").length === 1, `an unchanged status was not continued exactly once: ${JSON.stringify(first.list)}`)
  check((await skipReasons(host, "staleSkips")).some((item) => item.reason === "stale-status"), "no stale-status skip was logged")

  const capped = await host.createSession()
  const goalId = await startPlan(host, capped.sessionID)
  const record = (n: string) => JSON.stringify({ operation: "record-evidence", args: { goalId, criterionId: "C001", status: "fail", evidence: `E146 attempt ${n}` } })
  await host.prompt(capped, "Reply with the single word E146-CAP and use no tools. Later, each time a message asks you to continue the active ulw-loop run, " +
    `call the ulw_loop tool exactly once with ${record("<n>")}, where <n> counts up from 1 on each request, then end your turn without any other tool call.`)
  const second = await kinds(host, capped, "capped")
  check(second.list.filter((kind) => kind === "ulw").length === 8, `the cap did not stop after 8 continuations: ${JSON.stringify(second.list)}`)
  check((await skipReasons(host, "cappedSkips")).some((item) => item.reason === "continuation-cap-reached" && item.count === 8),
    "no continuation-cap-reached skip with count 8 was logged")
}

const SLEEPER = { category: "quick", run_in_background: true, task_summary: "e147 sleeper",
  prompt: "Run the shell command `sleep 25` with your shell tool, then reply with the single word E147-CHILD-DONE." }

/** 자식의 보고가 온 뒤 기록에서 task 호출과 보고 사이의 계속 진행을 본다. */
async function awaitChild(host: QaHost, session: Session, cursor: number, label: string) {
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await parentReported(host, session, cursor, (messages) => messages.some(reportOf(child.id, "E147-CHILD-DONE")))
  const { messages, list } = await kinds(host, session, label)
  const reportAt = messages.findIndex(reportOf(child.id, "E147-CHILD-DONE"))
  const taskAt = messages.findIndex((message) => message.type === "assistant" && tools([message], "task").length > 0)
  check(taskAt >= 0 && reportAt > taskAt, `the transcript lacks the task call or the child report: ${JSON.stringify(list)}`)
  return { between: list.slice(taskAt + 1, reportAt), after: list.slice(reportAt + 1), list }
}

// E147: 이 세션의 백그라운드 `task` 자식이 도는 동안 ulw-loop 계속 진행(N6)과 goal 계속 진행(F1)이 없고, 자식이 끝나면 계속 진행한다.
// 두 번째 세션은 goal 없이 열린 todo만 있다. 자식이 도는 동안 todo backstop 리마인더가 없다(F1).
export async function e147(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  await startPlan(host, session.sessionID)
  const cursor = feed.events.length
  await host.prompt(session, `Call the create_goal tool exactly once with ${JSON.stringify({ objective: "E147 wait for the child" })}. ` +
    `Then call the task tool exactly once with ${JSON.stringify(SLEEPER)}. Then end your turn without any other tool call. ` +
    'Later, when messages ask you to continue the goal or the active ulw-loop run, call the ulw_loop tool once with {"operation":"status"}, ' +
    'then call update_goal once with {"status":"complete"}, then end your turn.')
  const goalRun = await awaitChild(host, session, cursor, "goalSession")
  host.observations.goalSession = goalRun
  check(!goalRun.between.some((kind) => kind === "ulw" || kind === "goal"), `a continuation arrived while the child ran: ${JSON.stringify(goalRun.between)}`)
  check(goalRun.after.includes("ulw"), `no ulw-loop continuation after the child report: ${JSON.stringify(goalRun.after)}`)
  check((await skipReasons(host, "goalSkips")).some((item) => item.reason === "task-children-running"), "no task-children-running skip was logged")

  const todo = await host.createSession()
  const second = feed.events.length
  await host.prompt(todo, `Call the todo tool exactly once with ${JSON.stringify({ op: "init", items: ["E147 wait for the child"] })}. ` +
    `Then call the task tool exactly once with ${JSON.stringify(SLEEPER)}. Then end your turn without any other tool call.`)
  const todoRun = await awaitChild(host, todo, second, "todoSession")
  host.observations.todoSession = todoRun
  check(!todoRun.between.includes("todo"), `a todo reminder arrived while the child ran: ${JSON.stringify(todoRun.between)}`)
}

// E148: 실행 중에 온 사용자 프롬프트에만 `<omo-senpi-ulw-loop>` 블록이 붙는다(N3). idle 때의 프롬프트는 그대로이다.
export async function e148(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await startPlan(host, session.sessionID)
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: `Run the shell command \`sleep 20\` with your shell tool, then reply with the single word E148-FIRST. ${ON_CONTINUE_STATUS}` }, host.options)
  const running = await until(async () => tools(await host.transcript(session, "running"), "shell").some((part) => part.state.status === "running") ? true : undefined,
    60_000, host.options.signal)
  check(running === true, "the shell call did not start")
  await host.client.session.prompt({ sessionID: session.sessionID, text: "Also reply with the single word E148-STEERED." }, host.options)
  await host.idle(session)
  await host.prompt(session, "Reply with the single word E148-IDLE and use no tools.")

  const users = (await host.transcript(session, "transcript")).flatMap((message) => message.type === "user" ? [message.text] : [])
  host.observations.userTexts = users.map((text) => text.slice(0, 160) + (text.includes("<omo-senpi-ulw-loop>") ? " [+steering]" : ""))
  const first = users.find((text) => text.includes("E148-FIRST"))
  const steered = users.find((text) => text.includes("E148-STEERED"))
  const idle = users.find((text) => text.includes("E148-IDLE"))
  check(first !== undefined && steered !== undefined && idle !== undefined, `the three prompts are not in the transcript: ${JSON.stringify(users)}`)
  check(!first.includes("<omo-senpi-ulw-loop>"), "the first prompt (session idle) carries the steering block")
  check(steered.endsWith(`\n\n${STEERING_REMINDER}`), "the prompt sent while the session ran does not end with the steering block")
  check(!idle.includes("<omo-senpi-ulw-loop>"), "the idle prompt carries the steering block")
}

// E150: 이 세션에 계속할 Boulder 작업이 있으면 ulw-loop 계속 진행을 넣지 않는다(C10). Boulder 파일은 `.opencode-omo/boulder.json`이다.
// 그 idle은 ulw-execute 계속 진행이 맡는다(E156~E162). 모델이 그 지시문에서 계획을 실행하면 턴이 길어져 기한을 넘을 수 있다(실측:
// 첫 시도가 transport 기한 초과). 그래서 도구 없이 답하게 하고, ulw-execute 계속 진행이 한 번 들어왔는지도 본다.
export async function e150(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await startPlan(host, session.sessionID)
  mkdirSync(join(host.env.work, ".opencode-omo", "plans"), { recursive: true })
  writeFileSync(join(host.env.work, ".opencode-omo", "plans", "e150.md"), "## TODOs\n- [ ] 1. E150 task\n")
  writeFileSync(join(host.env.work, ".opencode-omo", "boulder.json"), JSON.stringify({
    schema_version: 2, active_work_id: "e150",
    works: { e150: { work_id: "e150", active_plan: ".opencode-omo/plans/e150.md", plan_name: "e150", session_ids: [`opencode:${session.sessionID}`],
      status: "active", started_at: new Date().toISOString(), updated_at: new Date().toISOString() } },
  }))

  await host.prompt(session, `Reply with the single word E150-OK and use no tools. ${ON_CONTINUE_STATUS} ` +
    "Whenever a message asks you to continue the ulw-execute work plan, do not read or change any file and use no tools: " +
    "reply with the single word CONTINUED and end your turn.")
  const { messages, list } = await kinds(host, session, "transcript")
  check(!list.includes("ulw"), `ulw-loop continued over Boulder work: ${JSON.stringify(list)}`)
  check(messages.filter((message) => message.type === "synthetic" && message.metadata?.kind === EXECUTE_KIND).length === 1,
    `the ulw-execute continuation did not arrive exactly once: ${JSON.stringify(list)}`)
  check((await skipReasons(host, "skips")).some((item) => item.reason === "boulder-continuation-active"), "no boulder-continuation-active skip was logged")
}

// E151: 계획이 complete가 되면 계속 진행이 멈추고 footer가 꺼진다. 실행 완료 기록(markRunCompleted)은 옮기지 않았으므로(오너 결정 Q2) 다른
// 표시(알림)도 없다. ulw-loop 계속 진행 메시지가 기록에 들어오면 QA가 엔진으로 계획을 끝낸다(모델의 도구 선택에 기대지 않는다).
// 계획이 끝나서 멈춘 것은 서버 로그의 이유 `inactive`로 본다. 계획이 남아 있으면 이유는 `stale-status`이다.
export async function e151(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  const cursor = feed.events.length
  await startPlan(host, session.sessionID)
  const turn = host.prompt(session, onceTool("create_goal", { objective: "E151 plan completion" },
    "Then end your turn without any other tool call. Later, when messages ask you to continue the goal or the active ulw-loop run, " +
    'call update_goal once with {"status":"complete"}, then end your turn without any other tool call.'))
  const continued = await until(async () => (await host.transcript(session, "continued")).some((message) => kindOf(message) === "ulw") ? true : undefined,
    180_000, host.options.signal)
  check(continued === true, "no ulw-loop continuation arrived while the plan and the goal were active")
  await completePlan(host, session.sessionID)
  await turn
  await host.idle(session)

  const { list } = await kinds(host, session, "transcript")
  check(list.filter((kind) => kind === "ulw").length === 1, `the ulw-loop continued after the plan completed: ${JSON.stringify(list)}`)
  check((await skipReasons(host, "skips")).some((item) => item.reason === "inactive"), "no inactive skip was logged after the plan completed")
  const afterFooter = await footer(session, host, "footerAfter")
  check("active" in afterFooter && !afterFooter.active, `the footer is still active after the plan completed: ${JSON.stringify(afterFooter)}`)
  const changes = footerChanges(host, session.sessionID, "footerChanges")
  check(changes.at(-1) === false && changes.includes(true), `the footer events are not on then off: ${JSON.stringify(changes)}`)
  const notices = feed.events.slice(cursor).filter((event) => event.type === "rpc.opencode-omo-plugin.notice")
  host.observations.notices = notices.map((event) => (event as { readonly data?: unknown }).data)
  check(notices.every((event) => !JSON.stringify((event as { readonly data?: unknown }).data).toLowerCase().includes("ulw")), "a ulw-loop notice was shown")
}
