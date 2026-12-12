import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { ProbedRequest, QaHost } from "../lib/e2e-host.ts"
import { CATEGORIES } from "../../src/category/definitions.ts"
import { categoryDescription } from "../../src/category/register.ts"
import { GATE_REVIEWER_VARIANT } from "../../src/gate-reviewer/agent.ts"
import { readSettings } from "../../src/options.ts"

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
  await host.events()

  // when
  await host.prompt(session, `Call the subagent tool exactly twice in this one reply: once with agent "quick", description "quick category check", and the prompt ${JSON.stringify(CHILD_PROMPT)}; once with agent "writing", description "writing category check", and the prompt ${JSON.stringify(CHILD_PROMPT)}. After both calls return, end your turn without any other tool call.`)

  // then
  const parent = await host.transcript(session, "parent")
  const child = (agent: string) => {
    const call = tools(parent, "subagent").find((part) => part.state.status === "completed" && part.state.input.agent === agent)
    check(call?.state.status === "completed", `the parent did not start a ${agent} subagent`)
    const id = isRecord(call.state.metadata) ? call.state.metadata.sessionID : undefined
    check(typeof id === "string", `the ${agent} subagent call has no child session id`)
    return id
  }
  const quick = child("quick")
  const writing = child("writing")
  await host.idle({ sessionID: quick })
  await host.idle({ sessionID: writing })

  const list = (await host.contexts(session, "parentRequests")).find((request) => request.subagent !== undefined)?.subagent
  check(list !== undefined, "no parent request carried the subagent tool")
  host.observations.subagentDescription = list
  const configured = readSettings(E33_OPTIONS, (problem) => { throw new Error(problem) }).categories
  for (const item of CATEGORIES.filter((entry) => entry.name !== "ultrabrain")) {
    check(list.includes(`- ${item.name}: ${categoryDescription(item, configured[item.name])}`),
      `the subagent list lacks ${item.name} with its description`)
  }
  check(!list.includes("- ultrabrain:"), "the disabled ultrabrain category is in the subagent list")
  check(!list.includes("- deep-low:") && !list.includes("- deep-high:"), "the subagent list shows a legacy deep name")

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
  await host.prompt(session, `Call the subagent tool exactly once with agent "quick", sessionID ${JSON.stringify(quick)}, description "quick follow-up", and the prompt ${JSON.stringify(FOLLOW_UP)}. After the call returns, end your turn without any other tool call.`)
  await host.idle({ sessionID: quick })

  // then
  const tails = userTails(await host.contexts({ sessionID: quick }, "quickRequestsAfterFollowUp"))
  check(tails.some((tail) => tail.endsWith(FOLLOW_UP)), "the follow-up prompt did not reach the quick child unchanged")
  check(tails.filter((tail) => tail.includes(category("quick").promptAppend)).length === 1, "the quick text was appended more than once")
}
