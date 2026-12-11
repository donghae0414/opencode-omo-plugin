import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { ULTRAWORK_DIRECTIVES, ULTRAWORK_REMINDER } from "../../src/ultrawork/directive.ts"

const CHILD_PROMPT = "ulw list the file names in the current directory, then end your turn."

// 서브에이전트의 프롬프트는 부모가 쓴 텍스트이다. 그래서 그 안의 키워드는 자식 세션에 지시문을 넣지 않는다.
export async function e21(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when
  await host.prompt(session, `Call the subagent tool exactly once with agent "explore", description "ultrawork child check", and the prompt ${JSON.stringify(CHILD_PROMPT)}. After the subagent call returns, end your turn without any other tool call.`)

  // then
  const parent = await host.transcript(session, "parent")
  const call = tools(parent, "subagent").find((part) => part.state.status === "completed" && part.state.input.agent === "explore")
  check(call?.state.status === "completed", "the parent did not start an explore subagent")
  const child = isRecord(call.state.metadata) ? call.state.metadata.sessionID : undefined
  check(typeof child === "string", "the explore subagent call has no child session id")
  await host.idle({ sessionID: child })
  const requests = await host.contexts({ sessionID: child }, "childRequests")
  check(requests.length > 0, "no request of the child session was probed")
  const messages = requests.flatMap((request) => request.messages)
  check(messages.some((message) => message.role === "user" && message.head.includes("ulw list the file names")),
    "the child session never received the ulw prompt, so the check proves nothing")
  const injected = messages.filter((message) => message.head.startsWith("<ultrawork-mode>") || message.head === ULTRAWORK_REMINDER.slice(0, 80))
  host.observations.childInjected = injected
  check(injected.length === 0, "the child session got the ultrawork directive or reminder")
  const parentRequests = await host.contexts(session, "parentRequests")
  check(!parentRequests.flatMap((request) => request.messages).some((message) => message.length === ULTRAWORK_DIRECTIVES.gpt.length),
    "the parent got the directive although its keyword was quoted")
}
