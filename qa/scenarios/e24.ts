import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { TODO_FANOUT_REMINDER } from "../../src/ultrawork/directive.ts"

const STEPS = "call the todo tool with op \"init\" and the phases Plan [a] and Build [b]; after that result, call the todo tool with op \"append\", phase \"Build\" and items [\"c\"]. Then reply DONE and call no other tools."

/** 리마인더가 없으면 false, 마지막의 별도 블록 하나로 있으면 true이다. 다른 모양(문자열에 이어 붙임 등)이면 실패한다. */
function reminded(blocks: readonly string[], where: string) {
  const at = blocks.flatMap((block, index) => (block.includes(TODO_FANOUT_REMINDER) ? [index] : []))
  if (at.length === 0) return false
  check(at.length === 1 && blocks.length >= 2 && blocks.at(-1) === TODO_FANOUT_REMINDER,
    `${where}: the fan-out reminder is not one separate last block (${blocks.length} blocks, reminder at ${at.join(",")})`)
  return true
}

/**
 * 모델에게 todo `init`과 `append`를 차례로 부르게 한다. todo 결과마다 리마인더를 받았는지 돌려준다.
 * `stored`는 세션에 저장한 결과이고, `requested`는 마지막 모델 요청(프로브가 본 요청)의 결과이다.
 */
export async function todoTurn(host: QaHost, session: Session, text: string, label: string) {
  await host.prompt(session, text)
  const states = tools(await host.transcript(session, label), "todo")
    .flatMap((part) => (part.state.status === "completed" ? [part.state] : []))
  const calls = states.map((state) => state.input.op)
  check(calls[0] === "init" && calls.includes("append"), `the model did not call todo init and then append (${calls.join(",")})`)
  const stored = states.map((state, index) =>
    reminded(state.content.map((block) => (block.type === "text" ? block.text : `[${block.type}]`)), `stored todo result ${index}`))
  const last = (await host.contexts(session, `${label}Requests`)).at(-1)
  check(last !== undefined, `no request was probed for ${label}`)
  const results = last.messages.flatMap((message) => message.results.filter((result) => result.name === "todo"))
  check(results.length >= 2, "the last request has fewer than two todo results, so the check proves nothing")
  const requested = results.map((result, index) => {
    const found = reminded(result.blocks, `requested todo result ${index}`)
    check(!found || result.type === "content", `requested todo result ${index} carries the reminder in a ${result.type} result`)
    return found
  })
  return { stored, requested }
}

// ultrawork 세션에서 첫 todo 목록의 결과만 fan-out 리마인더를 별도 블록으로 받는다. 뒤의 append 결과는 받지 않는다.
// 리마인더는 세션에 저장한 결과에 있고, 모델 요청에도 같은 모양으로 간다.
export async function e24(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when
  const { stored, requested } = await todoTurn(host, session, `ulw harness check: ${STEPS}`, "ulw")

  // then
  host.observations.reminded = { stored, requested }
  for (const [where, list] of [["stored", stored], ["requested", requested]] as const) {
    check(list[0] === true, `the first ${where} todo result in the ulw session did not get the fan-out reminder`)
    check(list.filter(Boolean).length === 1, `the fan-out reminder is on ${list.filter(Boolean).length} ${where} todo results, not exactly one`)
  }
}

export { STEPS as TODO_STEPS }
