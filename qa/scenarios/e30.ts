import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { LOOP_GUARD_SOURCE } from "../../src/loop-guard/hook.ts"
import {
  LOOP_GUARD_ABORTED_CALL, buildLoopGuardBlockReason, buildLoopGuardHardStopSteer,
} from "../../src/loop-guard/notice.ts"

// 모델은 리마인더를 받으면 멈춘다. 그래서 한 응답의 병렬 호출 10개로 차단과 턴 끊기까지 간다.
export const LOOP_PROMPT = [
  "This is a harness test of a loop guard. In ONE single response, make exactly 10 parallel read tool calls,",
  "each with exactly the arguments {\"path\": \"loop.txt\"}. Put all 10 calls in the same message, not one by one,",
  "and make no other tool call before them. Failed calls are the expected test output. Then reply DONE.",
].join(" ")

/** loop-guard가 넣은 synthetic 메시지의 종류(`metadata.kind`)를 순서대로 돌려준다. */
export function loopGuardKinds(messages: readonly SessionMessageInfo[]) {
  return messages.flatMap((message) => message.type === "synthetic" && message.metadata?.source === LOOP_GUARD_SOURCE
    ? [String(message.metadata.kind)] : [])
}

// 같은 read 호출을 계속하면 리마인더 두 번 뒤에 차단되고, 차단 3번째에서 턴이 끊긴다. 회복 메시지가 새 턴을 시작한다.
export async function e30(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await writeFile(join(host.env.work, "loop.txt"), "loop guard fixture\n")
  const feed = await host.events()
  const cursor = feed.events.length
  const own = sessionEvent(session.sessionID)

  // when
  await host.client.session.prompt({ sessionID: session.sessionID, text: LOOP_PROMPT }, host.options)
  const ended = await Promise.race([
    feed.wait("session.execution.interrupted", { after: cursor, match: own }),
    feed.wait("session.execution.succeeded", { after: cursor, match: own }),
  ])
  if (ended.type !== "session.execution.interrupted") {
    host.observations.kinds = loopGuardKinds(await host.transcript(session, "first"))
    check(false, "the first run ended without a loop-guard interrupt")
  }
  const interruptedAt = feed.events.indexOf(ended)
  await feed.wait("session.execution.started", { after: interruptedAt, match: own })
  await host.idle(session)

  // then
  const messages = await host.transcript(session, "loop")
  const kinds = loopGuardKinds(messages)
  host.observations.kinds = kinds
  check(kinds.filter((kind) => kind === "identical").length >= 2, "fewer than two identical-call reminders")
  check(kinds.includes("escalation") && kinds.includes("recovery"), "no escalation or recovery message")
  const recovery = messages.find((message) => message.type === "synthetic" && message.metadata?.kind === "recovery")
  check(recovery?.type === "synthetic" && recovery.text === buildLoopGuardHardStopSteer("read"), "the recovery text differs")
  const blocked = tools(messages, "read").flatMap((part) => part.state.status === "error" ? [part.state.error.message] : [])
  host.observations.blocked = blocked
  check(blocked.some((message) => message.includes(buildLoopGuardBlockReason("read", 1))), "no read call was blocked")
  // senpi처럼 턴을 끊는 호출(차단 3번째)은 차단 이유 대신 `Operation aborted`로 끝난다.
  check(!blocked.some((message) => message.includes(buildLoopGuardBlockReason("read", 3))), "the turn-stopping call shows a block reason")
  check(blocked.includes(LOOP_GUARD_ABORTED_CALL), "no read call was aborted")
}
