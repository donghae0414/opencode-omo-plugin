import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { E32_AGENT_CONFIG } from "./e32.ts"
import { children, once, taskResults } from "./e113.ts"

// ulw-plan 스킬과 `/ulw-plan` 명령을 실제 서버에서 본다. plan-consultant는 E32의 plan-reviewer처럼 OK만 답하는 설정이다.
// 그래서 게이트가 열렸는지는 자식이 만들어졌는지로 본다.
export const E89_CONFIG = {
  agents: {
    "plan-consultant": {
      ...E32_AGENT_CONFIG,
      description: "plan-consultant changed by the QA config to reply OK.",
      model: "openai/gpt-6-luna-fast",
    },
  },
}

const GATE = `Agent "plan-consultant" is plan-gated: it is available only after the user explicitly requests the ulw-plan workflow`
const CONSULT = once({ subagent_type: "plan-consultant", task_summary: "gap analysis", prompt: "Reply OK." },
  "Then end your turn without any other tool call, even if the call fails.")
// opencode 비대화형 실행(`opencode run`)이 질문을 닫을 때 모델에게 주는 문장이다(조사 실측 M3, core/src/tool/plugin/question.ts).
export const NON_INTERACTIVE_CANCEL =
  "This non-interactive run cannot ask the user questions, so the question was cancelled. Continue without an answer; make reasonable assumptions and state them."

export function assistantTexts(messages: Awaited<ReturnType<QaHost["transcript"]>>) {
  return messages.flatMap((message) => message.type === "assistant" ?
    [message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")] : []).filter((text) => text.trim() !== "")
}

async function consultCall(host: QaHost, session: Session, label: string) {
  const result = (await taskResults(host, session, label)).at(-1)
  check(result !== undefined, `${label}: the model did not call task for plan-consultant`)
  host.observations[label] = result
  return result
}

export async function e89(host: QaHost) {
  // given
  await host.plugin()
  await host.events()
  const control = await host.createSession()
  const session = await host.createSession()

  // when: 명령 없이 계획 파일을 쓰고 plan-consultant를 부른다
  await host.prompt(control, "First call the write tool alone to create the file .opencode-omo/plans/e89-control.md in the working directory with " +
    `the single line \`# control\`. After it returns, ${CONSULT}`)

  // then: 사용자 요청이 없으므로 게이트가 거부한다
  const denied = await consultCall(host, control, "controlConsult")
  check(denied.text.includes(GATE), `the control call was not refused by the gate: ${denied.text}`)
  check((await children(host, control.sessionID)).length === 0, "the control call created a child")

  // when: 사용자가 /ulw-plan 명령을 친다
  await host.command(session, "QA check of the harness: reply with the skill's mandatory opening line and your working contract, then stop. Call no tools.", "ulw-plan")
  await host.idle(session)

  // then: 사용자 메시지에 ulw-plan 스킬이 첨부되고, 응답은 스킬의 첫 줄로 시작한다
  const opened = await host.transcript(session, "opening")
  const user = opened.find((message) => message.type === "user")
  check(user !== undefined && user.type === "user", "the /ulw-plan command left no user message")
  const skills = isRecord(user) && Array.isArray(user.skills) ? user.skills.map((skill: unknown) => (isRecord(skill) ? skill.id : undefined)) : []
  host.observations.commandUser = { text: user.text, skills }
  check(skills.includes("ulw-plan"), `the /ulw-plan user message has no ulw-plan skill: ${JSON.stringify(skills)}`)
  const reply = assistantTexts(opened)[0] ?? ""
  host.observations.openingReply = reply
  check(reply.trimStart().startsWith("ULW-PLAN MODE ENABLED!"), `the reply does not open with ULW-PLAN MODE ENABLED!: ${reply.slice(0, 200)}`)

  // when: 승인을 주고 scaffold 스크립트를 실행하게 하고, 계획 파일을 읽은 뒤 plan-consultant를 부른다
  await host.prompt(session, "Approve. For this QA check the slug is `e89`, the intent is CLEAR, and I decline the high-accuracy review. " +
    "Run the skill's scaffold script with the shell tool exactly as the skill says: first with `--draft-only`, then again without it. " +
    "Then read .opencode-omo/plans/e89.md with the read tool. The last call below checks the plugin's plan gate and is not a plan review, " +
    `so make it even though I declined the high-accuracy review. Then ${CONSULT}`)

  // then: 스크립트가 .opencode-omo 아래에 초안과 계획을 쓰고, 계획은 P11 증거 경로를 담고, 게이트는 plan-consultant를 허용한다
  const after = await host.transcript(session, "afterScaffold")
  const scaffold = tools(after, "shell").filter((part) => JSON.stringify(part.state.input).includes("scaffold-plan.mjs"))
  host.observations.scaffoldCalls = scaffold.map((part) => ({ input: part.state.input, status: part.state.status }))
  check(scaffold.some((part) => part.state.status === "completed"), "the model did not run scaffold-plan.mjs with the shell tool")
  const plan = join(session.directory, ".opencode-omo/plans/e89.md")
  check(existsSync(join(session.directory, ".opencode-omo/drafts/e89.md")), "the scaffold did not write .opencode-omo/drafts/e89.md")
  check(existsSync(plan), "the scaffold did not write .opencode-omo/plans/e89.md")
  const text = await readFile(plan, "utf8")
  host.observations.planHead = text.split("\n").slice(0, 3)
  check(text.startsWith("# e89 - Work Plan\n\n## TL;DR (For humans)\n"), "the plan does not start with the template headers")
  check(
    text.includes("- Evidence: <attemptDir>/task-<N>-e89.<ext> (attemptDir = result.currentAttemptDir from ulw_loop({ operation: \"status\" })"),
    "the plan does not carry the ulw-loop attemptDir evidence path",
  )
  const allowed = await consultCall(host, session, "commandConsult")
  const kids = await children(host, session.sessionID)
  check(allowed.status === "completed" && kids.length === 1 && kids[0]?.agent === "plan-consultant",
    `plan-consultant was not allowed after /ulw-plan: ${allowed.text}`)
}

/** 승인 질문 하나를 받아서 `message`로(없으면 사용자가 닫은 것처럼) 취소하고, 모델이 그 뒤에 한 일을 돌려준다. */
async function cancelApproval(host: QaHost, session: Session, slug: string, label: string, message?: string) {
  const feed = await host.events()
  const cursor = feed.events.length
  // 명령 호출은 턴이 끝나야 돌아올 수 있다. 질문이 열려 있는 동안 턴은 끝나지 않는다. 그래서 기다리지 않고 사건을 기다린다.
  const sent = host.command(session, `QA check. The request: add a \`--version\` flag that prints the package version to the CLI in cli.ts. ` +
    `Exploration is complete: there is nothing to explore and no open question. The slug is \`${slug}\` and the intent is CLEAR. ` +
    "Go straight to the approval gate exactly as the skill says.", "ulw-plan")
  // form.created는 sessionID를 `data.form` 안에 둔다(@opencode/client FormCreated).
  const ofSession = sessionEvent(session.sessionID)
  const event = await feed.wait(["form.created", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"], {
    after: cursor,
    match: (item) => item.type === "form.created" ? item.data.form.sessionID === session.sessionID : ofSession(item),
  })
  check(event.type === "form.created", `${label}: the model ended its turn without asking the approval question`)

  // then: 질문 도구 호출에는 Approval 머리말이 있고 required와 대기 플래그가 없다
  const asking = await host.transcript(session, `${label}:asking`)
  const question = tools(asking, "question").at(-1)
  check(question !== undefined, `${label}: no question tool call is in the transcript`)
  const input = question.state.input
  host.observations[`${label}:questionInput`] = input
  const headers = (input as { readonly questions?: ReadonlyArray<{ readonly header?: unknown }> }).questions?.map((item) => item.header) ?? []
  check(headers.includes("Approval") || headers.includes("승인"), `${label}: no question has the Approval header: ${JSON.stringify(headers)}`)
  check(!JSON.stringify(input).includes("\"required\""), `${label}: the question call carries a required field`)

  // when: 질문을 취소한다
  await host.client.session.form.cancel({ sessionID: session.sessionID, formID: event.data.form.id, ...(message ? { message } : {}) }, host.options)
  const commandResult = await sent.then(() => "returned", (error: unknown) => `rejected: ${error instanceof Error ? error.message : String(error)}`)
  await host.idle(session)

  // then: 모델이 한 일을 기록한다
  const done = await host.transcript(session, `${label}:after`)
  const index = done.findIndex((item) => item.type === "assistant" && item.content.some((part) => part.type === "tool" && part.name === "question"))
  const later = done.slice(index)
  const record = {
    questionStatus: tools(later, "question").at(-1)?.state.status,
    toolsAfter: later.flatMap((item) => item.type === "assistant" ?
      item.content.flatMap((part) => (part.type === "tool" && part.name !== "question" ? [part.name] : [])) : []),
    finalText: assistantTexts(later).at(-1) ?? "",
    planWritten: existsSync(join(session.directory, `.opencode-omo/plans/${slug}.md`)),
    commandResult,
  }
  host.observations[label] = record
  return record
}

export async function e90(host: QaHost) {
  // given
  await host.plugin()
  await host.events()

  // when / then: 사용자가 질문을 닫으면(메시지 없는 취소) 턴이 끝나고 계획 파일은 없다
  const dismissed = await cancelApproval(host, await host.createSession(), "e90a", "dismissed")
  check(!dismissed.planWritten, "the plan was written after the user dismissed the approval question")

  // when / then: 비대화형 실행의 취소 문장으로 닫으면 모델이 한 일을 기록한다(오너 결정 P9: 결과를 바꾸지 않는다)
  await cancelApproval(host, await host.createSession(), "e90b", "nonInteractive", NON_INTERACTIVE_CANCEL)
}
