import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { TODO_FANOUT_REMINDER } from "../../src/ultrawork/directive.ts"

const STEPS = "call the todo tool with op \"init\" and the phases Plan [a] and Build [b]; after that result, call the todo tool with op \"append\", phase \"Build\" and items [\"c\"]. Then reply DONE and call no other tools."

/** 모델에게 todo `init`과 `append`를 차례로 부르게 하고, 마지막 요청의 todo 결과마다 리마인더가 붙었는지 돌려준다. */
export async function todoTurn(host: QaHost, session: Session, text: string, label: string) {
  await host.prompt(session, text)
  const calls = tools(await host.transcript(session, label), "todo")
    .flatMap((part) => (part.state.status === "completed" ? [part.state.input.op] : []))
  check(calls[0] === "init" && calls.includes("append"), `the model did not call todo init and then append (${calls.join(",")})`)
  const last = (await host.contexts(session, `${label}Requests`)).at(-1)
  check(last !== undefined, `no request was probed for ${label}`)
  const results = last.messages.flatMap((message) => message.results.filter((result) => result.name === "todo"))
  check(results.length >= 2, "the last request has fewer than two todo results, so the check proves nothing")
  return results.map((result) => result.tail.endsWith(TODO_FANOUT_REMINDER))
}

// ultrawork 세션에서 첫 todo 목록의 결과만 fan-out 리마인더를 받는다. 뒤의 append 결과는 받지 않는다.
export async function e24(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when
  const reminded = await todoTurn(host, session, `ulw harness check: ${STEPS}`, "ulw")

  // then
  host.observations.reminded = reminded
  check(reminded[0] === true, "the first todo result in the ulw session did not get the fan-out reminder")
  check(reminded.filter(Boolean).length === 1, `the fan-out reminder is on ${reminded.filter(Boolean).length} todo results, not exactly one`)
}

export { STEPS as TODO_STEPS }
