import { check } from "../lib/e2e-host.ts"
import type { ProbedRequest, QaHost } from "../lib/e2e-host.ts"
import { CATEGORIES } from "../../src/category/definitions.ts"
import { GATE_REVIEWER_VARIANT } from "../../src/gate-reviewer/agent.ts"
import { readSettings } from "../../src/options.ts"
import { children, once, onceTool, parentReported, reportOf, taskResults } from "./e113.ts"

export const E33_APPEND = "QA category append: end your reply with the word ROUTED."
// quick은 설정의 모델로, 모델을 설정하지 않은 writing은 메인 세션의 모델(openai/gpt-6-luna)로 실행해야 한다.
// artistry는 플러그인 설정과 opencode `agents.artistry`가 모두 모델을 정한다. opencode 설정이 이겨야 한다.
export const E33_OPTIONS = {
  categories: {
    quick: { model: "openai/gpt-6-luna-fast", prompt_append: E33_APPEND },
    artistry: { model: "openai/gpt-6-luna-fast", description: "QA artistry description." },
    ultrabrain: { disable: true },
    writing: { tools: { shell: false } },
    // gate-reviewer는 senpi처럼 deep, unspecified-high 순서로 본다. deep에는 모델이 없으므로 이 모델을 쓴다.
    // variant는 category의 `low`가 아니라 gate-reviewer의 `high`이다.
    "unspecified-high": { model: "openai/gpt-6-luna-fast", variant: "low" },
  },
}
export const E33_AGENTS = { artistry: { model: "openai/gpt-6-sol" } }

const CHILD_PROMPT = "Reply with the word OK."
const FOLLOW_UP = "Reply with the word AGAIN."
const category = (name: string) => CATEGORIES.find((item) => item.name === name)!
const userTails = (requests: readonly ProbedRequest[]) =>
  [...new Set(requests.flatMap((request) => request.messages.filter((message) => message.role === "user").map((message) => message.tail)))]

// category 서브에이전트의 등록, 모델 선택, category 문구를 실제 서버에서 확인한다.
export async function e33(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()

  // when
  await host.prompt(session, once({ tasks: [
    { category: "quick", name: "e33-quick", task_summary: "quick category check", prompt: CHILD_PROMPT },
    { category: "writing", task_summary: "writing category check", prompt: CHILD_PROMPT },
  ] }))

  // then
  const [result] = await taskResults(host, session, "parent")
  const kids = await children(host, session.sessionID)
  const quick = kids.find((child) => child.agent === "quick")?.id
  const writing = kids.find((child) => child.agent === "writing")?.id
  check(result?.status === "completed" && quick !== undefined && writing !== undefined, "the task batch did not create both category children")

  const list = (await host.contexts(session, "parentRequests")).find((request) => request.task !== undefined)?.task
  check(list !== undefined, "no parent request carried the task tool")
  host.observations.taskDescription = list
  const configured = readSettings(E33_OPTIONS, (problem) => { throw new Error(problem) }).categories
  for (const item of CATEGORIES.filter((entry) => entry.name !== "ultrabrain")) {
    const line = `  - ${item.name}: ${configured[item.name]?.description ?? item.description}`
    const guidance = item.callerGuidance?.replaceAll("\n", "\n    ")
    check(list.includes(`${line}${guidance ? `\n    ${guidance}` : ""}`),
      `the task category list lacks ${item.name} with its description and caller guidance`)
  }
  check(!list.includes("- ultrabrain:"), "the disabled ultrabrain category is in the task list")
  check(!list.includes("- deep-low:") && !list.includes("- deep-high:"), "the task list shows a legacy deep name")

  const artistry = await host.agent("artistry", "artistryAgent")
  check(artistry.model?.providerID === "openai" && artistry.model.id === "gpt-6-sol",
    "opencode agents.artistry.model did not win over the plugin's categories.artistry.model")
  const reviewer = await host.agent("gate-reviewer", "gateReviewerAgent")
  check(reviewer.model?.providerID === "openai" && reviewer.model.id === "gpt-6-luna-fast",
    "gate-reviewer did not take the unspecified-high model")
  check(reviewer.model.variant === GATE_REVIEWER_VARIANT, "gate-reviewer did not run at its own variant high")
  const writingAgent = await host.agent("writing", "writingAgent")
  check(writingAgent.permissions.some((rule) => rule.action === "shell" && rule.effect === "deny"),
    "categories.writing.tools did not add a shell deny rule")

  const quickRequests = await host.contexts({ sessionID: quick }, "quickRequests")
  const writingRequests = await host.contexts({ sessionID: writing }, "writingRequests")
  host.observations.models = { quick: quickRequests.map((request) => request.model), writing: writingRequests.map((request) => request.model) }
  check(quickRequests.length > 0 && quickRequests.every((request) => request.model === "gpt-6-luna-fast"),
    "the quick child did not run on its configured model")
  check(writingRequests.length > 0 && writingRequests.every((request) => request.model === "gpt-6-luna"),
    "the writing child did not run on the main session model")

  check(userTails(quickRequests).some((tail) => tail.endsWith(`${CHILD_PROMPT}\n\n${category("quick").promptAppend}\n\n${E33_APPEND}`)),
    "the quick child's prompt does not end with the quick text and the configured prompt_append")
  check(userTails(writingRequests).some((tail) => tail.endsWith(`${CHILD_PROMPT}\n\n${category("writing").promptAppend}`)),
    "the writing child's prompt does not end with the writing text")

  // when
  const cursor = feed.events.length
  await host.prompt(session, onceTool("task_send", { to: "e33-quick", message: FOLLOW_UP }))
  await parentReported(host, session, cursor, (messages) => messages.some(reportOf(quick, "AGAIN")))

  // then
  const tails = userTails(await host.contexts({ sessionID: quick }, "quickRequestsAfterFollowUp"))
  check(tails.some((tail) => tail.endsWith(FOLLOW_UP)), "the follow-up prompt did not reach the quick child unchanged")
  check(tails.filter((tail) => tail.includes(category("quick").promptAppend)).length === 1, "the quick text was appended more than once")
}
