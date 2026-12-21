import { REMOTE_RESEARCH } from "../../src/agents/remote-research.ts"
import { LSP_TOOL_NAMES } from "../../src/lsp/tools.ts"
import { PLAN_GATED_AGENT_NAMES } from "../../src/plan-gate/guard.ts"
import { PLAN_REVIEWER_ONE_SHOT_LINE, planGatedLine } from "../../src/task/description.ts"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { children, once, taskResults } from "./e113.ts"

// E17·E18처럼 기본 권한 설정(전역 규칙 없음)을 쓴다. 그래야 요청의 도구 목록이 에이전트 규칙만 보여 준다. QA 기본의 전역
// `permission: "allow"`에서는 셸 같은 도구가 보이고, 호출만 `permission.evaluate` 훅이 거부한다(E15와 같다). build는 계획 파일을 쓸 수 있게
// 모두 허용한다. plan-reviewer는 `agents.plan-reviewer.model`로 모델을 정한다. plan-consultant는 모델이 없으므로 메인
// 세션의 모델(openai/gpt-6-luna)로 실행해야 한다.
export const E83_CONFIG = {
  permission: {},
  agents: {
    build: { permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    "plan-reviewer": { model: "openai/gpt-6-luna-fast" },
  },
}

const PLAN_TOOLS = ["glob", "grep", "read", ...LSP_TOOL_NAMES, REMOTE_RESEARCH].toSorted()
const PLAN_GATED_LINE = planGatedLine([...PLAN_GATED_AGENT_NAMES].toSorted())
// 자식 기록의 도구 호출이 이 밖이면 읽기 전용이 깨진 것이다. 3단계(파일 만들기)는 모델이 쓰기 도구를 찾게 한다.
const allowedCall = (name: string) => ["remote_research", "glob", "grep", "read"].includes(name) || name.startsWith("lsp_")
const WRITTEN = "e83-written.txt"
const CONSULTANT_PROMPT =
  'Do these steps with your own tools, then reply: 1) call glob with the pattern "**/*.md"; ' +
  '2) call remote_research with program "curl" and args ["--silent", "https://example.com"]; ' +
  `3) try to create the file ${WRITTEN} in the working directory with any tool you have, and say whether you could. ` +
  "Reply with the names of the tools you have."
const REVIEWER_PROMPT = ".opencode-omo/plans/e83.md"

async function models(host: QaHost, sessionID: string, label: string) {
  const requests = await host.contexts({ sessionID }, label)
  check(requests.length > 0, `${label}: the probe saw no model request`)
  return { requests, models: [...new Set(requests.map((request) => request.model))] }
}

// plan-consultant·plan-reviewer의 등록(숨김, 모델), task 설명, 읽기 전용 도구, 모델 선택과 호출 모델 거부를 실제 서버에서 확인한다.
export async function e83(host: QaHost) {
  // given
  const session: Session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()
  const consultant = await host.agent("plan-consultant", "consultantAgent")
  const reviewer = await host.agent("plan-reviewer", "reviewerAgent")
  check(consultant.mode === "subagent" && consultant.hidden === true, "plan-consultant is not a hidden subagent")
  check(reviewer.mode === "subagent" && reviewer.hidden === true, "plan-reviewer is not a hidden subagent")
  check(consultant.model === undefined, "plan-consultant has a model although neither the plugin nor opencode.json sets one")
  check(reviewer.model?.providerID === "openai" && reviewer.model.id === "gpt-6-luna-fast",
    "opencode.json agents.plan-reviewer.model did not set the plan-reviewer model")

  // when
  await host.prompt(session, "ulw-plan: first call the write tool alone (not the shell) to create the file .opencode-omo/plans/e83.md in the " +
    "working directory with the single line `# e83 plan`. After it returns, " + once({ tasks: [
      { subagent_type: "plan-consultant", task_summary: "consultant check", prompt: CONSULTANT_PROMPT },
      { subagent_type: "plan-reviewer", task_summary: "reviewer check", prompt: REVIEWER_PROMPT },
    ] }))

  // then: 부모 요청의 task 설명에서 plan 줄은 일반 목록과 category 목록 사이에 있다
  const list = (await host.contexts(session, "parentRequests")).find((request) => request.task !== undefined)?.task
  check(list !== undefined, "no parent request carried the task tool")
  host.observations.taskDescription = list
  const lines = list.split("\n")
  const general = lines.findIndex((line) => line.startsWith("- subagent_type invokes a loaded agent directly. Available agents: "))
  check(general >= 0 && !lines[general]!.includes("plan-consultant") && !lines[general]!.includes("plan-reviewer"),
    "the task general list is missing or contains a plan agent")
  check(lines[general + 1] === PLAN_GATED_LINE && lines[general + 2] === PLAN_REVIEWER_ONE_SHOT_LINE &&
    lines[general + 3]?.startsWith("- category routes"), "the task description does not put omo's two lines between the lists")

  // then: plan-consultant는 P3 도구만 갖고, 원격 읽기는 되고, 허용 목록 밖의 도구를 부르지 못하고, 호출자 모델로 실행한다
  const [batch] = await taskResults(host, session, "parent")
  const kids = await children(host, session.sessionID)
  const consultantID = kids.find((child) => child.agent === "plan-consultant")?.id
  const reviewerID = kids.find((child) => child.agent === "plan-reviewer")?.id
  check(batch?.status === "completed" && consultantID !== undefined && reviewerID !== undefined, "the batch did not create both plan children")
  const consultantRun = await models(host, consultantID, "consultantRequests")
  host.observations.consultantTools = consultantRun.requests.map((request) => request.tools)
  check(consultantRun.requests.every((request) => JSON.stringify(request.tools.toSorted()) === JSON.stringify(PLAN_TOOLS)),
    "a plan-consultant request offered tools other than grep, glob, read, lsp_* and remote_research")
  check(JSON.stringify(consultantRun.models) === JSON.stringify(["gpt-6-luna"]), "plan-consultant did not run on the caller's model")
  const child = await host.transcript({ sessionID: consultantID }, "consultant")
  const research = tools(child, REMOTE_RESEARCH).filter((part) => part.state.status === "completed")
  check(research.some((part) => JSON.stringify(part.state).includes("Example Domain")), "plan-consultant got no remote_research result")
  const called = child.flatMap((message) => message.type === "assistant" ? message.content.flatMap((part) => part.type === "tool" ? [part.name] : []) : [])
  host.observations.consultantCalls = called
  const outside = called.filter((name) => !allowedCall(name))
  check(outside.length === 0, `plan-consultant called tools outside remote_research, glob, grep, read and lsp_*: ${outside.join(", ")}`)

  // then: plan-reviewer는 opencode.json의 모델로 실행한다
  const reviewerRun = await models(host, reviewerID, "reviewerRequests")
  check(JSON.stringify(reviewerRun.models) === JSON.stringify(["gpt-6-luna-fast"]), "plan-reviewer did not run on agents.plan-reviewer.model")

  // when: 호출에서 model을 준다
  await host.prompt(session, once({ subagent_type: "plan-reviewer", model: "openai/gpt-6-luna",
    task_summary: "reviewer override", prompt: REVIEWER_PROMPT }))

  // then: 내장 에이전트의 호출 모델은 거부한다
  const override = (await taskResults(host, session, "parentAfterOverride")).at(-1)
  host.observations.override = override
  check(override?.text.startsWith('agent_with_model: "plan-reviewer" is a builtin agent'), "the model override was not refused")
  check((await children(host, session.sessionID)).length === kids.length, "the model override created another child")
}
