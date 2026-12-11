import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { TODO_STEPS, todoTurn } from "./e24.ts"

// ultrawork가 아닌 세션의 todo 결과는 fan-out 리마인더를 받지 않는다.
export async function e25(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when
  const { stored, requested } = await todoTurn(host, session, `Harness check: ${TODO_STEPS}`, "plain")

  // then
  host.observations.reminded = { stored, requested }
  check(![...stored, ...requested].includes(true), "a todo result in a session without ultrawork got the fan-out reminder")
}
