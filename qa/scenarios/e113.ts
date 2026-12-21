import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { CATEGORIES } from "../../src/category/definitions.ts"
import { categoryPromptAppend } from "../../src/category/register.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { node, nodePrompt, runs, startText, waitForRun } from "./workflow-support.ts"

// E113~E120은 `task` 도구(P1)를 실제 opencode serve에서 본다. 자식은 플러그인이 parentID로 만든 opencode 세션이다.
// 모델이 도구를 정확히 한 번 부르도록 인자를 JSON으로 준다. 판정은 모델의 답이 아니라 세션 목록, 기록, 도구 결과로 한다.

export const once = (args: Readonly<Record<string, unknown>>, then = "Then end your turn without any other tool call.") =>
  onceTool("task", args, then)

export const onceTool = (tool: string, args: Readonly<Record<string, unknown>>, then = "Then end your turn without any other tool call.") =>
  `Call the ${tool} tool exactly once with these exact arguments: ${JSON.stringify(args)}. ${then}`

/** 부모의 `parentID` 자식 세션이다. */
export async function children(host: QaHost, parentID: string) {
  const { data } = await host.client.session.list({ directory: host.env.work }, host.options)
  return data.filter((session) => session.parentID === parentID)
}

export function firstUserText(messages: readonly SessionMessageInfo[]) {
  const first = messages.find((message) => message.type === "user")
  return first?.type === "user" ? first.text : undefined
}

/** 도구 결과의 본문이다. opencode는 문자열 결과를 text part 배열로 저장한다(실측 E113 첫 실행). */
function contentText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return JSON.stringify(content)
  return content.flatMap((part: unknown) =>
    typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" ? [part.text] : []).join("\n")
}

/** 부모 기록의 `task`(또는 `tool`) 도구 결과이다. 끝났으면 본문, 실패했으면 오류 문장이다. */
export async function taskResults(host: QaHost, session: Pick<Session, "sessionID">, label: string, tool = "task") {
  return tools(await host.transcript(session, label), tool).map((part) => part.state.status === "completed"
    ? { status: "completed", text: contentText(part.state.content) }
    : part.state.status === "error" ? { status: "error", text: part.state.error.message } : { status: part.state.status, text: "" })
}

/**
 * 자식의 보고(`<background-result>` synthetic)가 부모 기록에 들어오기를 기다린 뒤, 부모가 쉴 때까지 기다린다. 보고는 부모의 아직 끝나지 않은
 * 첫 실행에 steer로 들어갈 수도 있고 새 실행을 열 수도 있다(실측: 리뷰 실행에서는 같은 실행에 들어갔다). 그래서 실행 횟수를 세지 않는다.
 * 부모의 inbox 전달과 실행 끝마다 기록을 다시 읽는다. 보고는 이 둘 중 하나보다 늦게 기록에 들어갈 수 없다.
 */
export async function parentReported(host: QaHost, session: Session, cursor: number, reported: (messages: readonly SessionMessageInfo[]) => boolean) {
  const feed = await host.events()
  let after = cursor
  for (;;) {
    const event = await feed.wait(["session.inbox.delivered", "session.execution.succeeded"], { after, match: sessionEvent(session.sessionID) })
    after = feed.events.indexOf(event) + 1
    if (reported(await host.transcript(session, "parentReport"))) break
  }
  await host.idle(session)
}

export const reportOf = (childID: string, text: string) => (message: SessionMessageInfo) => message.type === "synthetic" &&
  message.text.includes(`<background-result kind="subagent" sessionID="${childID}"`) && message.text.includes(text)

const QUICK = CATEGORIES.find((category) => category.name === "quick")

// E113: category=quick 자식은 부모의 parentID 자식이고, 첫 프롬프트 끝에 quick category 문구가 있고, 끝나면 opencode가 부모를 깨운다.
export async function e113(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  const cursor = feed.events.length

  await host.prompt(session, once({ category: "quick", prompt: "Reply with the single word E113-CHILD-OK.", run_in_background: true, task_summary: "e113 probe" }))
  const [spawned] = await children(host, session.sessionID)
  check(spawned !== undefined, "the task call made no child session")
  await parentReported(host, session, cursor, (messages) => messages.some(reportOf(spawned.id, "E113-CHILD-OK")))

  const [started] = await taskResults(host, session, "parent")
  host.observations.taskResult = started
  check(started?.status === "completed" && started.text.startsWith("Started task e113 probe (st_"), `unexpected task result: ${JSON.stringify(started)}`)
  const kids = await children(host, session.sessionID)
  host.observations.children = kids.map((kid) => ({ id: kid.id, parentID: kid.parentID, agent: kid.agent, title: kid.title, metadata: kid.metadata }))
  check(kids.length === 1 && kids[0]?.agent === "quick", "expected exactly one quick child with the parent as parentID")
  const child = kids[0]!
  const prompt = firstUserText(await host.transcript({ sessionID: child.id }, "child"))
  check(QUICK !== undefined && prompt?.startsWith("Reply with the single word E113-CHILD-OK.") === true &&
    prompt.endsWith(categoryPromptAppend(QUICK, undefined)), "the child's first prompt does not end with the quick category text")
  const messages = await host.transcript(session, "parentAfterWake")
  const report = messages.findIndex(reportOf(child.id, "E113-CHILD-OK"))
  host.observations.report = messages[report]
  check(report >= 0, "the parent did not receive the child's background-result")
  check(messages.slice(report + 1).some((message) => message.type === "assistant"), "the parent did not take a turn after the report")
}

// E114: subagent_type=explore와 load_skills. 첫 프롬프트 앞에 ast-grep SKILL.md 블록이 있고, 없는 스킬은 omo 문장으로 알린다.
export async function e114(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  await host.prompt(session, once({ subagent_type: "explore", prompt: "Reply with the single word E114-EXPLORE-OK.", run_in_background: false,
    load_skills: ["ast-grep", "e114-missing-skill"] }))

  const [result] = await taskResults(host, session, "parent")
  host.observations.taskResult = result
  check(result?.status === "completed" && result.text.includes("E114-EXPLORE-OK"), "the explore child's answer is not in the task result")
  check(result.text.endsWith("Missing skills: e114-missing-skill. Child started without them."), "the missing skill line is not omo's text")
  const kids = await children(host, session.sessionID)
  check(kids.length === 1 && kids[0]?.agent === "explore", "expected exactly one explore child")
  const prompt = firstUserText(await host.transcript({ sessionID: kids[0]!.id }, "child"))
  host.observations.childPromptHead = prompt?.slice(0, 200)
  check(prompt?.startsWith('<skill name="ast-grep" location="') === true && prompt.endsWith("Reply with the single word E114-EXPLORE-OK."),
    "the child's first prompt does not start with the ast-grep skill block")
}

// E115: category와 subagent_type을 같이 주면, 그리고 내장 에이전트에 model을 주면 omo 오류 문장이 그대로 오고 자식은 없다.
export async function e115(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  await host.prompt(session, once({ category: "quick", subagent_type: "explore", prompt: "Reply OK." }))
  await host.prompt(session, once({ subagent_type: "explore", model: "openai/gpt-6-luna", prompt: "Reply OK." }))

  const results = await taskResults(host, session, "parent")
  host.observations.taskResults = results
  check(results[0]?.text === "Provide EITHER category OR subagent_type, not both. Remove one and retry.", "the both-targets text differs")
  check(results[1]?.text === 'agent_with_model: "explore" is a builtin agent that runs on its designated model chain; a call-site model would replace that chain. Change it with agents.explore.model or agents.explore.models in omo.json. Remove model and retry.',
    "the agent_with_model text differs")
  check((await children(host, session.sessionID)).length === 0, "a refused call created a child session")
}

export const E116_OPTIONS = { agents: { librarian: { allowed_subagents: ["librarian"] } } }
const NESTING = "Subagent nesting limit reached: this spawn would run at depth 2, beyond max_depth 1. Do not delegate further - do this work yourself with the tools you already have."

// E116: task.max_depth 1(기본)에서 자식의 task(explore)는 omo 문장으로 거부된다. agents.librarian.allowed_subagents에 librarian이 있으면
// 같은 깊이의 task(librarian)는 시작한다.
export async function e116(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  const inner = [
    `Call the task tool with these exact arguments: ${JSON.stringify({ subagent_type: "explore", prompt: "Reply with the single word E116-EXPLORE.", run_in_background: false })}.`,
    `Then call the task tool with these exact arguments: ${JSON.stringify({ subagent_type: "librarian", prompt: "Reply with the single word E116-LIBRARIAN.", run_in_background: false })}.`,
    "Then reply with the exact text of both tool results.",
  ].join(" ")

  await host.prompt(session, once({ category: "quick", prompt: inner, run_in_background: false }))

  const kids = await children(host, session.sessionID)
  check(kids.length === 1, "expected exactly one quick child")
  const child = kids[0]!
  const nested = await taskResults(host, { sessionID: child.id }, "child")
  host.observations.nestedResults = nested
  check(nested.some((result) => result.text === NESTING), "the nested explore spawn was not refused with omo's nesting text")
  const grandchildren = await children(host, child.id)
  host.observations.grandchildren = grandchildren.map((kid) => ({ id: kid.id, parentID: kid.parentID, agent: kid.agent }))
  check(grandchildren.length === 1 && grandchildren[0]?.agent === "librarian", "the allowed librarian grandchild was not created (or explore was)")
  check(nested.some((result) => result.status === "completed" && result.text.includes("E116-LIBRARIAN")), "the librarian grandchild's answer is missing")
}

export const E121_OPTIONS = { task: { default_concurrency: 1 }, agents: { librarian: { allowed_subagents: ["librarian"] } } }

// E121: 모델별 slot 1에서 깊이 1 quick 자식이 같은 모델의 librarian 손자를 foreground로 부른다. omo처럼 자식이 기다리는 동안 자기 slot을
// 내놓아야 손자가 시작한다. 내놓지 않으면 손자는 대기열에 머물고 둘 다 끝나지 않는다(교착).
export async function e121(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  const inner = `Call the task tool exactly once with these exact arguments: ${JSON.stringify({ subagent_type: "librarian", prompt: "Reply with the single word E121-INNER.", run_in_background: false })}. Then reply with the exact text of the tool result.`

  await host.prompt(session, once({ category: "quick", prompt: inner, run_in_background: false }))

  const [child] = await children(host, session.sessionID)
  check(child?.agent === "quick", "expected one quick child")
  const grandchildren = await children(host, child.id)
  host.observations.sessions = [child, ...grandchildren].map((kid) => ({ id: kid.id, parentID: kid.parentID, agent: kid.agent, model: kid.model }))
  check(grandchildren.length === 1 && grandchildren[0]?.agent === "librarian", "the librarian grandchild was not created")
  check(JSON.stringify(grandchildren[0]?.model) === JSON.stringify(child.model), "the child and the grandchild do not share one model slot")
  const nested = await taskResults(host, { sessionID: child.id }, "child")
  host.observations.nestedResults = nested
  check(nested.some((result) => result.status === "completed" && result.text.includes("E121-INNER")), "the grandchild's answer did not reach the child")
  const outer = await taskResults(host, session, "parent")
  host.observations.outerResults = outer
  check(outer[0]?.status === "completed" && outer[0].text.includes("E121-INNER"), "the child's foreground result did not reach the parent")
}

export const E117_CONFIG = {
  permission: {},
  agents: { build: { permissions: [{ action: "*", resource: "*", effect: "allow" }, { action: "subagent", resource: "librarian", effect: "deny" }] } },
}

// E117: 사용자 권한 규칙이 subagent 대상(librarian)을 거부하면, 그리고 plan 게이트가 닫혀 있으면(plan-reviewer) 자식 세션을 만들기 전에 거부한다.
export async function e117(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  await host.prompt(session, once({ subagent_type: "librarian", prompt: "Reply OK.", run_in_background: true }))
  await host.prompt(session, once({ subagent_type: "plan-reviewer", prompt: ".opencode-omo/plans/e117.md", run_in_background: true }))

  const results = await taskResults(host, session, "parent")
  host.observations.taskResults = results
  check(results[0]?.status === "error", "the denied librarian spawn did not fail")
  check(results[1]?.status === "error" && results[1].text.includes('Agent "plan-reviewer" is plan-gated'), "the closed plan gate did not refuse plan-reviewer")
  check((await children(host, session.sessionID)).length === 0, "a refused spawn created a child session")
}

export const E118_OPTIONS = { task: { default_concurrency: 1 } }

async function workflowNodes(host: QaHost) {
  const { data } = await host.client.session.list({ directory: host.env.work }, host.options)
  return data.filter((item) => item.metadata?.["opencode-omo-plugin.internal"] === "workflow")
}

// E118: 모델별 slot 1에서 workflow 노드 1개와 같은 모델의 task 자식 2개는 한 번에 하나씩만 실행된다.
export async function e118(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  const cursor = feed.events.length
  const definition = { key: "e118-slot", name: "E118 slot", nodes: [{ id: "n", category: "quick", prompt: nodePrompt("Reply with the single word E118-NODE.") }] }
  const batch = { category: "quick", run_in_background: true, tasks: [
    { prompt: "Reply with the single word E118-ONE." }, { prompt: "Reply with the single word E118-TWO." },
  ] }

  await host.prompt(session, startText(definition, `Then call the task tool exactly once with these exact arguments: ${JSON.stringify(batch)}. Then end your turn without any other tool call.`))
  const [batchResult] = await taskResults(host, session, "parent")
  host.observations.batchResult = batchResult
  check(batchResult?.text.includes("(pending) queue:") === true, "no task child waited for the model slot")
  // 기다리는 task 자식은 slot을 받을 때 세션이 생긴다. 부모 턴은 그보다 먼저 끝날 수 있다(실측: 노드가 아직 도는 동안 부모가 끝남).
  // 그래서 세션이 생길 때마다 다시 센다.
  let kids = await children(host, session.sessionID)
  let node = await workflowNodes(host)
  for (let after = cursor; kids.length < 2 || node.length < 1;) {
    const created = await feed.wait("session.created", { after })
    after = feed.events.indexOf(created) + 1
    kids = await children(host, session.sessionID)
    node = await workflowNodes(host)
  }
  const ids = [...kids, ...node].map((item) => item.id)
  check(kids.length === 2 && node.length === 1, `expected 2 task children and 1 workflow node, found ${kids.length} and ${node.length}`)
  for (const id of ids) {
    await feed.wait(["session.execution.succeeded", "session.execution.failed"], { after: cursor, match: sessionEvent(id) })
  }
  let running = 0
  let most = 0
  const timeline: string[] = []
  for (const event of feed.events.slice(cursor)) {
    const id = (event.data as { readonly sessionID?: string }).sessionID
    if (id === undefined || !ids.includes(id)) continue
    if (event.type === "session.execution.started") running += 1
    if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") running -= 1
    if (event.type.startsWith("session.execution.")) timeline.push(`${event.type}:${id}`)
    most = Math.max(most, running)
  }
  host.observations.timeline = timeline
  check(most === 1, `more than one same-model child ran at once (${most})`)
}

// E119: run_in_background false와 배치 2개는 두 자식의 최종 답을 도구 결과 하나에 같이 돌려준다.
export async function e119(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  await host.prompt(session, once({ category: "quick", run_in_background: false, tasks: [
    { prompt: "Reply with the single word E119-ONE." }, { prompt: "Reply with the single word E119-TWO." },
  ] }))

  const [result] = await taskResults(host, session, "parent")
  host.observations.taskResult = result
  check(result?.status === "completed" && result.text.startsWith("Batch completed.\n1. "), "the batch result is not a completed batch")
  check(result.text.includes("(completed): E119-ONE") && result.text.includes("(completed): E119-TWO"), "a child's final answer is missing")
  check((await children(host, session.sessionID)).length === 2, "expected two child sessions")
}

export const E122_OPTIONS = { task: { default_concurrency: 1, max_depth: 2 } }

const E122_INNER = once({ category: "quick", run_in_background: false,
  prompt: "Run the shell command `sleep 20` with your shell tool, then reply with the single word E122-INNER." },
"Then reply with the exact text of the tool result.")
const E122_DEFINITION = { key: "e122-park-stop", name: "E122 park stop", nodes: [
  { id: "outer", category: "quick", prompt: nodePrompt(E122_INNER) },
  { id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 60` with your shell tool, then reply with the single word E122-LONG.") },
] }

// E122: 모델별 slot 1에서 노드 outer가 foreground `task`를 기다리는 동안 slot을 내놓고, 그 slot을 대기열 머리인 노드 long이 받는다.
// 이때 사용자 Stop을 하면 outer의 도구 호출이 끊기고 내놓은 slot은 버려진다. Resume에서 outer는 omo `ResumeCapacity.acquire`처럼 slot을 다시 받은
// 뒤에 이어 간다. 그래서 Resume 뒤 outer의 첫 실행은 long의 실행이 끝난 뒤에 시작한다.
// E122와 E123이 같이 쓴다. outer가 slot을 내놓고 long이 도는 동안 사용자 Stop까지 한다.
async function stoppedWhileParked(host: QaHost, definition: typeof E122_DEFINITION) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: startText(definition, "Then call the workflow tool once more with action \"wait\", that run_id and detach false. Then end your turn.") }, host.options)
  const running = await waitForRun(host, "running", (run) => run.runKey === definition.key)
  const sessions = await until(async () => {
    const found = await workflowNodes(host)
    const outer = found.find((item) => item.metadata?.["nodeId"] === "outer")
    const long = found.find((item) => item.metadata?.["nodeId"] === "long")
    return outer && long && { outer, long }
  }, 180_000, host.options.signal)
  check(sessions !== undefined, "the outer and long node sessions were not both created")
  const { outer, long } = sessions
  const calling = await until(async () => tools(await host.transcript({ sessionID: outer.id }, "outer"), "task")
    .find((part) => part.state.status === "running"), 180_000, host.options.signal)
  check(calling !== undefined, "outer never waited on a task call")
  // 멈추기 전의 모양: outer는 task를 기다리고, long이 slot을 갖고 돈다. 손자는 대기열에 있어 세션이 없다.
  const busy = (id: string) => {
    const last = feed.events.findLast((event) => sessionEvent(id)(event) && event.type.startsWith("session.execution."))
    return last?.type === "session.execution.started"
  }
  host.observations.beforeStop = { longBusy: busy(long.id), grandchildren: (await children(host, outer.id)).length }
  check(busy(long.id), "inconclusive: long was not running while outer waited (outer did not park its slot to long)")
  check((await children(host, outer.id)).length === 0, "inconclusive: the grandchild started, so long does not hold the only slot")

  const stopAt = feed.events.length
  const answer = await host.env.request(`/api/session/${session.sessionID}/interrupt`, { method: "POST" }) as { readonly interrupted?: boolean }
  check(answer.interrupted === true, "the parent was not running when the user stopped it")
  await waitForRun(host, "paused", (run) => run.runId === running.runId && run.status === "paused")
  await feed.wait("session.execution.interrupted", { after: stopAt, match: sessionEvent(long.id) })
  await host.idle(session)
  await host.idle({ sessionID: outer.id })
  await host.idle({ sessionID: long.id })
  host.observations.outerTaskAtStop = (await taskResults(host, { sessionID: outer.id }, "outer-stop")).at(-1)
  return { session, feed, running, outer, long, busy }
}

export async function e122(host: QaHost) {
  const { session, feed, running, outer, long } = await stoppedWhileParked(host, E122_DEFINITION)

  const resumeAt = feed.events.length
  const timeline = () => feed.events.slice(resumeAt).flatMap((event) => {
    const label = sessionEvent(outer.id)(event) ? "outer" : sessionEvent(long.id)(event) ? "long" : undefined
    return label !== undefined && event.type.startsWith("session.execution.") ? [`${event.type}:${label}`] : []
  })
  // Resume 뒤에 먼저 오는 쪽이 판정한다. long의 실행 끝이 먼저이면 outer는 slot이 빈 뒤에 이어 간다. outer의 실행 시작이 먼저이면
  // slot 1에서 두 노드가 같이 돈다(고치기 전 dc1e993 플러그인의 실측: Resume 직후 outer가 다시 시작했다).
  const first = feed.wait(["session.execution.started", "session.execution.succeeded", "session.execution.failed"], { after: resumeAt,
    match: (event) => (sessionEvent(outer.id)(event) && event.type === "session.execution.started") ||
      (sessionEvent(long.id)(event) && event.type !== "session.execution.started") })
  await host.prompt(session, "The workflow run resumes on its own now. Reply with the single word OK and call no tools.")
  const decided = await first
  host.observations.firstAfterResume = `${decided.type}:${sessionEvent(outer.id)(decided) ? "outer" : "long"}`
  host.observations.timeline = timeline()
  check(sessionEvent(long.id)(decided), "outer resumed while long still held the only slot")
  const done = await waitForRun(host, "done", (run) => run.runId === running.runId && run.status === "completed", 480_000).catch(async (error: unknown) => {
    const last = (await runs(host)).find((run) => run.runId === running.runId)
    host.observations.runAtTimeout = last && { status: last.status, nodes: last.nodes.map((item) => ({ id: item.id, state: item.state, output: item.output })) }
    host.observations.timeline = timeline()
    throw error
  })
  host.observations.timeline = timeline()
  // outer가 Resume 뒤 `task`를 다시 부르는지는 모델이 고른다. 그래서 outer가 끝났는지만 본다.
  check(node(done, "long").output?.includes("E122-LONG"), "long did not finish after Resume")
  check(node(done, "outer").state === "completed", "outer did not finish after Resume")
}

const E123_DEFINITION = { ...E122_DEFINITION, key: "e123-park-crash", name: "E123 park crash" }

// E123: E122와 같이 Stop 뒤 Resume하고, outer가 slot을 기다리는 동안(long이 아직 돈다) 서버를 SIGKILL로 죽인다. omo처럼 outer의 기록은
// slot을 받을 때까지 `paused`이므로, 재시작 복구는 끊긴 실행의 결과(`interrupted`)로 outer를 끝내지 않고 이어 간다. 고치기 전(05f68a1)에는
// outer가 `interrupted`로 끝났다.
export async function e123(host: QaHost) {
  const { session, feed, running, outer, long, busy } = await stoppedWhileParked(host, E123_DEFINITION)
  const resumeAt = feed.events.length
  // 부모 턴이 끝나기를 기다리지 않는다. 기다리면 run이 그동안 끝난다(실측 E123 첫 실행).
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: "The workflow run resumes on its own now. Reply with the single word OK and call no tools." }, host.options)
  await waitForRun(host, "resumed", (run) => run.runId === running.runId && run.status === "running")
  // Stop은 long도 끊는다. Resume이 long에 보낸 이어 가기 프롬프트의 실행이 시작한 뒤에 죽인다(실측: run이 running이 된 때에는 아직 쉬고 있었다).
  await feed.wait("session.execution.started", { after: resumeAt, match: sessionEvent(long.id) })
  const outerStarted = feed.events.slice(resumeAt).some((event) => sessionEvent(outer.id)(event) && event.type === "session.execution.started")
  host.observations.beforeKill = { longBusy: busy(long.id), outerStarted }
  check(busy(long.id) && !outerStarted, "inconclusive: the kill did not land while outer waited for the slot")
  await host.restart({ graceful: false })
  // 플러그인은 location을 처음 쓸 때 다시 뜨고, 그때 재시작 복구를 한다(E104와 같음).
  await host.plugin()
  const settled = await waitForRun(host, "settled after the kill", (run) => run.runId === running.runId &&
    ["completed", "failed", "cancelled"].includes(run.status), 480_000).catch(async (error: unknown) => {
    const last = (await runs(host)).find((run) => run.runId === running.runId)
    host.observations.runAtTimeout = last && { status: last.status, nodes: last.nodes.map((item) => ({ id: item.id, state: item.state, output: item.output })) }
    throw error
  })
  host.observations.afterKill = { status: settled.status, nodes: settled.nodes.map((item) => ({ id: item.id, state: item.state, output: item.output })) }
  check(node(settled, "outer").state === "completed", `outer is ${node(settled, "outer").state} after the kill`)
  check(settled.status === "completed", `the run is ${settled.status} after the kill`)
}

const E120_AGENT = [
  "---",
  "description: QA echo agent defined as a user markdown file.",
  "mode: subagent",
  "---",
  "You are qa-echo. Whatever you are asked, reply with exactly E120-MD-AGENT-OK and nothing else.",
  "",
].join("\n")

// E120: opencode 에이전트 디렉터리의 사용자 md 서브에이전트를 task(subagent_type)로 부른다(오너 결정: md 에이전트 위치).
export async function e120(host: QaHost) {
  const dir = join(host.env.root, "config", "opencode", "agent")
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, "qa-echo.md"), E120_AGENT)
  // 서버는 시작할 때 설정 디렉터리의 에이전트 파일을 읽는다. 파일을 둔 뒤 서버를 다시 시작한다.
  await host.restart()
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  await host.prompt(session, once({ subagent_type: "qa-echo", prompt: "Reply now.", run_in_background: false }))

  const [result] = await taskResults(host, session, "parent")
  host.observations.taskResult = result
  check(result?.status === "completed" && result.text.includes("E120-MD-AGENT-OK"), "the md agent's answer is not in the task result")
  const kids = await children(host, session.sessionID)
  host.observations.children = kids.map((kid) => ({ id: kid.id, parentID: kid.parentID, agent: kid.agent }))
  check(kids.length === 1 && kids[0]?.agent === "qa-echo", "the child does not run the md agent")
}
