import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { ULTRAWORK_DIRECTIVE, ULTRAWORK_REMINDER } from "../../src/ultrawork/directive.ts"
import { children, once, taskResults } from "./e113.ts"

const CHILD_PROMPT = "ulw list the file names in the current directory, then end your turn."

// 서브에이전트의 프롬프트는 부모가 쓴 텍스트이다. 그래서 그 안의 키워드는 자식 세션에 지시문을 넣지 않는다.
export async function e21(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when
  await host.prompt(session, once({ subagent_type: "explore", task_summary: "ultrawork child check", prompt: CHILD_PROMPT }))

  // then
  const [result] = await taskResults(host, session, "parent")
  const [child] = await children(host, session.sessionID)
  check(result?.status === "completed" && child?.agent === "explore", "the parent did not complete an explore task")
  const requests = await host.contexts({ sessionID: child.id }, "childRequests")
  check(requests.length > 0, "no request of the child session was probed")
  const messages = requests.flatMap((request) => request.messages)
  check(messages.some((message) => message.role === "user" && message.head.includes("ulw list the file names")),
    "the child session never received the ulw prompt, so the check proves nothing")
  const injected = messages.filter((message) => message.head.startsWith("<ultrawork-mode>") || message.head === ULTRAWORK_REMINDER.slice(0, 80))
  host.observations.childInjected = injected
  check(injected.length === 0, "the child session got the ultrawork directive or reminder")
  const parentRequests = await host.contexts(session, "parentRequests")
  check(!parentRequests.flatMap((request) => request.messages).some((message) => message.length === ULTRAWORK_DIRECTIVE.length),
    "the parent got the directive although its keyword was quoted")
}
