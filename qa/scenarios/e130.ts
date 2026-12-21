import { createHash } from "node:crypto"
import { CATEGORIES } from "../../src/category/definitions.ts"
import { PLAN_REVIEWER_ONE_SHOT_LINE, planGatedLine } from "../../src/task/description.ts"
import { ULTRAWORK_DIRECTIVE } from "../../src/ultrawork/directive.ts"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { children, once, parentReported, reportOf, taskResults } from "./e113.ts"

// E130·E131은 코어 `subagent`를 끄고 코어 `cancel`은 남긴 P3를 실제 opencode serve에서 본다.

// opencode 코어 `cancel`은 `full_codemode` 실험 플래그가 켜져 있을 때만 등록된다(core/src/tool/plugin/cancel.ts). 그래서 플래그를 켠다.
export const E130_CONFIG = { experimental: { full_codemode: true } }

const AGENTS_LINE = "- subagent_type invokes a loaded agent directly. Available agents: "
const CATEGORY_HEAD = "- category routes to the category worker. Available categories:\n"
const TASK_TOOLS = ["task", "task_send", "task_output", "task_cancel"]

// E130: 도구 목록과 모델 요청에 코어 `subagent`가 없고 코어 `cancel`은 있고, `task` 설명 끝에 omo의 에이전트 줄, plan 두 줄, category 목록이 있다.
export async function e130(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")

  const names = await host.toolNames("registeredTools")
  check(!names.includes("subagent"), `core subagent is still registered: ${names.join(", ")}`)
  check(names.includes("cancel"), `core cancel is not registered: ${names.join(", ")}`)
  check(TASK_TOOLS.every((name) => names.includes(name)), `a task tool is missing: ${names.join(", ")}`)

  await host.prompt(session, "Reply with the single word E130-OK and call no tools.")
  const request = (await host.contexts(session, "parentRequests")).find((item) => item.task !== undefined)
  check(request !== undefined, "no parent request carried the task tool")
  host.observations.requestTools = request.tools
  check(!request.tools.includes("subagent") && request.tools.includes("cancel"),
    `the model request does not offer cancel without subagent: ${request.tools.join(", ")}`)
  const description = request.task!
  host.observations.taskDescription = description

  const agentsLine = description.split("\n").find((line) => line.startsWith(AGENTS_LINE))
  check(agentsLine !== undefined, "the task description has no omo agent line")
  const agents = agentsLine.slice(AGENTS_LINE.length).split(", ")
  check(agents.includes("explore") && agents.includes("librarian"), `the agent line lacks explore or librarian: ${agents.join(", ")}`)
  check(!agents.some((name) => name.startsWith("plan-") || CATEGORIES.some((category) => category.name === name)),
    `a plan agent or a category is in the general agent line: ${agents.join(", ")}`)
  check(description.includes(`${agentsLine}\n${planGatedLine(["plan-consultant", "plan-reviewer"])}\n${PLAN_REVIEWER_ONE_SHOT_LINE}\n${CATEGORY_HEAD}`),
    "the agent line is not followed by omo's two plan lines and the category list head")

  const categories = description.slice(description.indexOf(CATEGORY_HEAD) + CATEGORY_HEAD.length)
  const listed = categories.split("\n").filter((line) => line.startsWith("  - ")).map((line) => line.slice(4, line.indexOf(":")))
  check(JSON.stringify(listed) === JSON.stringify(CATEGORIES.map((category) => category.name).toSorted()),
    `the category list is not the nine categories in name order: ${listed.join(", ")}`)
  const last = CATEGORIES.find((category) => category.name === listed.at(-1))!
  const lastEntry = `  - ${last.name}: ${last.description}${last.callerGuidance ? `\n    ${last.callerGuidance.replaceAll("\n", "\n    ")}` : ""}`
  check(description.endsWith(lastEntry), "the task description does not end with the category list")
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

// omo 원본(oh-my-openagent 26b30fd7af) `packages/omo-senpi/skills/ultrawork/SKILL.md`와 `skills/mass-ulw/SKILL.md`의 위임 문장이다.
const OMO_DIRECTIVE_LINES = [
  "spawn a planning child via `task` only when",
  "queries, `task(...)` spawns",
  "Spawn independent `task(...)` children in the same",
  "Delegate through the `task` tool: `prompt` plus exactly ONE of",
  "`task_output`, steer it with `task_send`, end it with `task_cancel`;",
  "`/tasks` lists what this session spawned. Curated agents are read-only",
  "1. Spawn a reviewer child via `task` with",
]
const OMO_MASS_ULW_LINE = "For fully independent workers, plain parallel `task` spawns are simpler."
const CHILD_REPLY = "E131-CHILD-OK"

// E131: ulw 세션의 모델 요청에 omo 원문 위임 문장을 가진 지시문이 그대로 들어가고, 모델은 `task`로 위임한다. 불러온 스킬도 omo 원문 문장이다.
export async function e131(host: QaHost) {
  check(OMO_DIRECTIVE_LINES.every((line) => ULTRAWORK_DIRECTIVE.includes(line)), "the shipped directive lacks an omo delegation line")
  check(!ULTRAWORK_DIRECTIVE.includes("`subagent`") && !ULTRAWORK_DIRECTIVE.includes("`cancel`"),
    "the shipped directive still names the core subagent or cancel tool")
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  const cursor = feed.events.length

  await host.prompt(session, `ulw ${once({ subagent_type: "explore", prompt: `Reply with the single word ${CHILD_REPLY} and use no tools.`,
    run_in_background: true, task_summary: "e131 probe" }, "Then end your turn without any other tool call, and do not wait for the child.")}`)
  const requests = await host.contexts(session, "parentRequests")
  const directive = sha256(ULTRAWORK_DIRECTIVE)
  check(requests.some((request) => request.messages.some((message) => message.role === "user" && message.sha256 === directive)),
    "no parent request carried the shipped directive text")

  const [spawned] = await children(host, session.sessionID)
  check(spawned !== undefined && spawned.agent === "explore", "the task call made no explore child")
  await parentReported(host, session, cursor, (messages) => messages.some(reportOf(spawned.id, CHILD_REPLY)))
  const started = (await taskResults(host, session, "taskResults")).find((result) => result.text.startsWith("Started task e131 probe (st_"))
  host.observations.taskResult = started
  check(started?.status === "completed", "the parent did not delegate through task")

  await host.prompt(session, "Call the skill tool exactly once to load the mass-ulw skill. Then end your turn without any other tool call.")
  const skill = (await taskResults(host, session, "skillResults", "skill")).find((result) => result.status === "completed")
  check(skill !== undefined && skill.text.includes(OMO_MASS_ULW_LINE), "the loaded mass-ulw skill does not carry omo's task wording")
  check(!skill.text.includes("`subagent` calls"), "the loaded mass-ulw skill still names subagent calls")
}
