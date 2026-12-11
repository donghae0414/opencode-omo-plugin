import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { ULTRAWORK_DIRECTIVE } from "../../src/ultrawork/directive.ts"
import { TODO_STEPS, todoTurn } from "./e24.ts"

// 플러그인 옵션 `todo_fanout_reminder: false`이면 ulw 세션의 todo 결과도 fan-out 리마인더를 받지 않는다.
// ultrawork 키워드는 그대로 동작한다.
export async function e29(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when
  const { stored, requested } = await todoTurn(host, session, `ulw harness check: ${TODO_STEPS}`, "ulw")

  // then
  host.observations.reminded = { stored, requested }
  const last = (await host.contexts(session, "armed")).at(-1)
  check(last?.messages.some((message) => message.role === "user" && message.length === ULTRAWORK_DIRECTIVE.length &&
    message.head === ULTRAWORK_DIRECTIVE.slice(0, 80)) === true, "the ulw prompt did not get the directive, so the check proves nothing")
  check(![...stored, ...requested].includes(true), "a todo result got the fan-out reminder although todo_fanout_reminder is false")
}
