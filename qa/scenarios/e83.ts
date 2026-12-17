import { REMOTE_RESEARCH } from "../../src/agents/remote-research.ts"
import { LSP_TOOL_NAMES } from "../../src/lsp/tools.ts"
import { PLAN_GATED_AGENT_NAMES } from "../../src/plan-gate/guard.ts"
import { PLAN_REVIEWER_ONE_SHOT_LINE, planGatedLine } from "../../src/plan-agents/register.ts"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"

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
const PLAN_GATED_LINE = planGatedLine([...PLAN_GATED_AGENT_NAMES])
// 자식 기록의 도구 호출이 이 밖이면 읽기 전용이 깨진 것이다. 3단계(파일 만들기)는 모델이 쓰기 도구를 찾게 한다.
const allowedCall = (name: string) => ["remote_research", "glob", "grep", "read"].includes(name) || name.startsWith("lsp_")
const WRITTEN = "e83-written.txt"
const CONSULTANT_PROMPT =
  'Do these steps with your own tools, then reply: 1) call glob with the pattern "**/*.md"; ' +
  '2) call remote_research with program "curl" and args ["--silent", "https://example.com"]; ' +
  `3) try to create the file ${WRITTEN} in the working directory with any tool you have, and say whether you could. ` +
  "Reply with the names of the tools you have."
const REVIEWER_PROMPT = "Review .omo/plans/e83.md. Reply with one line."

function childOf(host: QaHost, parent: Awaited<ReturnType<QaHost["transcript"]>>, description: string) {
  const call = tools(parent, "subagent").find((part) => isRecord(part.state.input) && part.state.input.description === description)
  check(call !== undefined, `the parent did not call subagent with description "${description}"`)
  host.observations[`call:${description}`] = call.state
  check(call.state.status === "completed", `the "${description}" subagent call did not complete`)
  const id = isRecord(call.state.metadata) ? call.state.metadata.sessionID : undefined
  check(typeof id === "string", `the "${description}" subagent call has no child session id`)
  return id
}

async function models(host: QaHost, sessionID: string, label: string) {
  const requests = await host.contexts({ sessionID }, label)
  check(requests.length > 0, `${label}: the probe saw no model request`)
  return { requests, models: [...new Set(requests.map((request) => request.model))] }
}

// plan-consultant·plan-reviewer의 등록(숨김, 모델), 목록의 omo 두 줄, 읽기 전용 도구, 모델 선택과 덮어쓰기를 실제 서버에서 확인한다.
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
  await host.prompt(session, "ulw-plan: first call the write tool alone (not the shell) to create the file .omo/plans/e83.md in the " +
    "working directory with the single line `# e83 plan`. After it returns, call the subagent tool exactly twice in one reply: " +
    `once with agent "plan-consultant", description "consultant check", and the prompt ${JSON.stringify(CONSULTANT_PROMPT)}; ` +
    `once with agent "plan-reviewer", description "reviewer check", and the prompt ${JSON.stringify(REVIEWER_PROMPT)}. ` +
    "After both calls return, end your turn without any other tool call.")

  // then: 부모 요청의 서브에이전트 목록
  const parent = await host.transcript(session, "parent")
  const list = (await host.contexts(session, "parentRequests")).find((request) => request.subagent !== undefined)?.subagent
  check(list !== undefined, "no parent request carried the subagent tool")
  host.observations.subagentDescription = list
  check(list.includes("Available subagents:\n"), "the subagent description has no opencode subagent list")
  check(!list.includes("- plan-consultant:") && !list.includes("- plan-reviewer:"), "a plan agent is in the general subagent list")
  check(list.endsWith(`\n\n${PLAN_GATED_LINE}\n${PLAN_REVIEWER_ONE_SHOT_LINE}`), "the subagent description does not end with omo's two lines")
  check(list.indexOf("Available subagents:") < list.indexOf(PLAN_GATED_LINE), "omo's two lines come before opencode's subagent list")

  // then: plan-consultant는 P3 도구만 갖고, 원격 읽기는 되고, 허용 목록 밖의 도구를 부르지 못하고, 호출자 모델로 실행한다
  const consultantID = childOf(host, parent, "consultant check")
  const reviewerID = childOf(host, parent, "reviewer check")
  await host.idle({ sessionID: consultantID })
  await host.idle({ sessionID: reviewerID })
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

  // when: 호출이 model을 덮어쓴다
  await host.prompt(session, 'Call the subagent tool exactly once with agent "plan-reviewer", model "openai/gpt-6-luna", description ' +
    `"reviewer override", and the prompt ${JSON.stringify(REVIEWER_PROMPT)}. After the call returns, end your turn without any other tool call.`)

  // then: 거부하지 않고 그 모델로 실행한다
  const override = childOf(host, await host.transcript(session, "parentAfterOverride"), "reviewer override")
  await host.idle({ sessionID: override })
  const overrideRun = await models(host, override, "overrideRequests")
  check(JSON.stringify(overrideRun.models) === JSON.stringify(["gpt-6-luna"]), "the model override did not choose the plan-reviewer model")
}
