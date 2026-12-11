import { check } from "../lib/e2e-host.ts"
import type { ProbedMessage, QaHost, Session } from "../lib/e2e-host.ts"
import { ULTRAWORK_DIRECTIVE, ULTRAWORK_REMINDER } from "../../src/ultrawork/directive.ts"

const FIRST = "ulw harness check one: reply with plain text only and call no tools."
const QUOTED = 'Harness check two: what does "ulw" stand for? Answer in one sentence and call no tools.'
const NEGATED = "Harness check three: do not use ulw for this. Reply OK and call no tools."
const AGAIN = "ulw harness check four: reply OK and call no tools."
const AFTER_COMPACTION = "ulw harness check five: reply OK and call no tools."

/** 세션의 마지막 요청에서 `text`로 시작하는 가장 늦은 사용자 메시지의 바로 앞 메시지이다. senpi처럼 지시문은 사용자 메시지 앞에 온다. */
async function preceding(host: QaHost, session: Session, text: string, label: string): Promise<ProbedMessage | undefined> {
  const requests = await host.contexts(session, label)
  const last = requests.at(-1)
  check(last !== undefined, `no request was probed for ${label}`)
  const index = last.messages.findLastIndex((message) => message.role === "user" && message.head === text.slice(0, 80))
  check(index !== -1, `the probed request for ${label} has no user message "${text}"`)
  return last.messages[index - 1]
}

const isDirective = (message: ProbedMessage | undefined, directive: string) =>
  message?.role === "user" && message.length === directive.length && message.head === directive.slice(0, 80)
const isReminder = (message: ProbedMessage | undefined) =>
  message?.role === "user" && message.length === ULTRAWORK_REMINDER.length && message.head === ULTRAWORK_REMINDER.slice(0, 80)

/** 세션의 마지막 요청 전체에서 지시문 메시지와 리마인더 메시지의 개수이다. 지시문이 어느 위치에 들어가도 센다. */
async function injected(host: QaHost, session: Session, directive: string, label: string) {
  const requests = await host.contexts(session, label)
  const last = requests.at(-1)
  check(last !== undefined, `no request was probed for ${label}`)
  return {
    directives: last.messages.filter((message) => isDirective(message, directive)).length,
    reminders: last.messages.filter(isReminder).length,
  }
}

// 모델이 그 뒤에 도구를 부르면 todo backstop이 턴을 더 이어갈 수 있다. 그래서 마지막이 아닌 처음 텍스트 응답을 본다.
async function firstReplyText(host: QaHost, session: Session, label: string) {
  const messages = await host.transcript(session, label)
  const texts = messages.flatMap((message) => message.type === "assistant" ?
    [message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")] : [])
  return texts.find((text) => text.trim() !== "") ?? ""
}

// gpt-6-luna도 다른 모델과 같은 지시문(ultrawork 스킬 본문)을 받는다.
export async function e20(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()
  const directive = ULTRAWORK_DIRECTIVE

  // when / then: 첫 키워드 메시지 바로 앞에 전체 지시문이 있고, 응답은 필수 첫 줄로 시작한다
  await host.prompt(session, FIRST)
  check(isDirective(await preceding(host, session, FIRST, "first"), directive), "the first ulw prompt was not preceded by the directive")
  const reply = await firstReplyText(host, session, "firstReply")
  host.observations.firstReply = reply
  // gpt-6-luna는 이 지시문에서 표시 뒤에 같은 줄로 답을 잇기도 한다. 지시문을 받았는지는 응답이 표시로 시작하는지로 본다.
  check(reply.trimStart().startsWith("ULTRAWORK MODE ENABLED!"), "the reply to the first ulw prompt does not open with ULTRAWORK MODE ENABLED!")

  // when / then: 따옴표 안의 언급과 부정된 언급은 아무것도 받지 않는다. 요청 전체에 지시문은 FIRST 앞의 하나뿐이고 리마인더는 없다
  await host.prompt(session, QUOTED)
  const quoted = await injected(host, session, directive, "quoted")
  check(quoted.directives === 1 && quoted.reminders === 0,
    `a quoted mention got the directive or the reminder (${quoted.directives} directives, ${quoted.reminders} reminders)`)
  await host.prompt(session, NEGATED)
  const negated = await injected(host, session, directive, "negated")
  check(negated.directives === 1 && negated.reminders === 0,
    `a negated mention got the directive or the reminder (${negated.directives} directives, ${negated.reminders} reminders)`)

  // when / then: 같은 세션의 두 번째 키워드는 리마인더만 받는다
  await host.prompt(session, AGAIN)
  check(isReminder(await preceding(host, session, AGAIN, "again")), "the second ulw prompt was not preceded by the reminder")

  // when / then: 압축 뒤의 다음 키워드는 전체 지시문을 다시 받는다
  await host.client.session.compact({ sessionID: session.sessionID }, host.options)
  await host.idle(session)
  await host.prompt(session, AFTER_COMPACTION)
  const requests = await host.contexts(session, "afterCompaction")
  const last = requests.at(-1)!
  check(!last.messages.some((message) => message.head === FIRST.slice(0, 80)), "compaction kept the first ulw prompt, so the check proves nothing")
  check(isDirective(await preceding(host, session, AFTER_COMPACTION, "afterCompactionTrigger"), directive),
    "the first ulw prompt after compaction was not preceded by the full directive")
}
