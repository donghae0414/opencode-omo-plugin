import { check } from "../lib/e2e-host.ts"
import type { ProbedRequest, QaHost, Session } from "../lib/e2e-host.ts"
import { FIRST_TURN_REMINDER } from "../../src/todo/first-turn.ts"

const FIRST = "Harness check one: write the word READY in your reply and end your turn."
const SECOND = "Harness check two: write the word AGAIN in your reply and end your turn."

const isUser = (text: string) => (message: ProbedRequest["messages"][number] | undefined) =>
  message?.role === "user" && message.head === text.slice(0, 80)
const isReminder = (message: ProbedRequest["messages"][number] | undefined) =>
  message?.role === "user" && message.length === FIRST_TURN_REMINDER.length && message.head === FIRST_TURN_REMINDER.slice(0, 80)

/** 세션의 마지막 요청이다. 그 요청에 `text`로 시작하는 사용자 메시지가 있어야 한다. */
async function lastRequest(host: QaHost, session: Session, text: string, label: string) {
  const last = (await host.contexts(session, label)).at(-1)
  check(last !== undefined, `no request was probed for ${label}`)
  check(last.messages.some(isUser(text)), `the last probed request for ${label} has no user message "${text}"`)
  return last
}

/** 첫 요청 바로 뒤에 첫 턴 리마인더가 있는지 본다. */
function reminderAfterFirst(request: ProbedRequest) {
  const index = request.messages.findIndex(isUser(FIRST))
  return index !== -1 && isReminder(request.messages[index + 1])
}

// 첫 턴 리마인더의 무장 결정은 ctx.storage에 있다. 그래서 서버를 다시 시작한 뒤의 요청에도 첫 요청 바로 뒤에 리마인더가 있다.
export async function e28(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()
  await host.prompt(session, FIRST)
  check(reminderAfterFirst(await lastRequest(host, session, FIRST, "beforeRestart")),
    "the first request did not get the first-turn reminder before the restart, so the check proves nothing")

  // when
  await host.restart()
  await host.events()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.prompt(session, SECOND)

  // then
  const after = await lastRequest(host, session, SECOND, "afterRestart")
  check(after.messages.some(isUser(FIRST)), "the request after the restart has no first request, so the check proves nothing")
  check(reminderAfterFirst(after), "the first-turn reminder is not right after the first request after the restart")
}
