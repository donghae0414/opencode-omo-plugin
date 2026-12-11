import { check, tools } from "../lib/e2e-host.ts"
import type { ProbedMessage, ProbedRequest, QaHost } from "../lib/e2e-host.ts"
import { ULTRAWORK_DIRECTIVE, ULTRAWORK_REMINDER } from "../../src/ultrawork/directive.ts"

const LOAD = 'Harness check one: call the skill tool exactly once with id "ultrawork", then reply OK and call no other tools.'
const TRIGGER = "ulw harness check two: reply OK and call no tools."
const ATTACHED = "ulw harness check three: reply OK and call no tools."
const SKILL_CONTENT = '<skill_content name="ultrawork">'

const isDirective = (message: ProbedMessage | undefined) =>
  message?.role === "user" && message.length === ULTRAWORK_DIRECTIVE.length && message.head === ULTRAWORK_DIRECTIVE.slice(0, 80)
const isReminder = (message: ProbedMessage | undefined) =>
  message?.role === "user" && message.length === ULTRAWORK_REMINDER.length && message.head === ULTRAWORK_REMINDER.slice(0, 80)

function lastRequest(requests: readonly ProbedRequest[], label: string) {
  const last = requests.at(-1)
  check(last !== undefined, `no request was probed for ${label}`)
  return last
}

// ultrawork 스킬을 불러온 세션에서는 키워드가 전체 지시문을 다시 넣지 않는다. 스킬 본문이 이미 지시문이다.
export async function e23(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when: 모델이 skill 도구로 ultrawork 스킬을 불러온다. 따옴표 안의 이름은 키워드가 아니다.
  await host.prompt(session, LOAD)

  // then
  const loaded = tools(await host.transcript(session, "load"), "skill")
    .find((part) => part.state.status === "completed" && part.state.input.id === "ultrawork")
  check(loaded !== undefined, "the model did not load the ultrawork skill, so the check proves nothing")
  const afterLoad = lastRequest(await host.contexts(session, "loadRequests"), "load")
  check(!afterLoad.messages.some(isDirective) && !afterLoad.messages.some(isReminder), "loading the skill injected the directive or the reminder")

  // when / then: 그 뒤의 키워드는 리마인더만 받고, 요청 어디에도 숨은 전체 지시문이 없다
  await host.prompt(session, TRIGGER)
  const triggered = lastRequest(await host.contexts(session, "triggerRequests"), "trigger")
  const index = triggered.messages.findLastIndex((message) => message.role === "user" && message.head === TRIGGER.slice(0, 80))
  check(index !== -1, `the probed request has no user message "${TRIGGER}"`)
  check(isReminder(triggered.messages[index + 1]), "the ulw prompt after the skill load was not followed by the reminder")
  check(!triggered.messages.some(isDirective), "the ulw prompt after the skill load got the full directive again")

  // when / then: 사용자가 같은 메시지에 ultrawork 스킬을 첨부하면 그 메시지에는 아무것도 넣지 않는다
  const attachedSession = await host.createSession()
  await host.client.session.prompt({ sessionID: attachedSession.sessionID, text: ATTACHED, skills: [{ id: "ultrawork" }] }, host.options)
  await host.idle(attachedSession)
  const attached = lastRequest(await host.contexts(attachedSession, "attachedRequests"), "attached")
  check(attached.messages.some((message) => message.role === "user" && message.head.startsWith(SKILL_CONTENT)),
    "the attached skill is not in the request, so the check proves nothing")
  check(!attached.messages.some(isDirective) && !attached.messages.some(isReminder),
    "a ulw prompt that attaches the ultrawork skill got the directive or the reminder")
}
