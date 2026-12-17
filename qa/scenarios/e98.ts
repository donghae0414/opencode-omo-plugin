import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { nodePrompt, runEvents, startText, waitForRun } from "./workflow-support.ts"

const DEFINITION = {
  key: "e98-wake",
  name: "E98 wake",
  nodes: [
    { id: "one", category: "quick", prompt: nodePrompt("Reply with the single word ONE-DONE.") },
    { id: "two", category: "quick", prompt: nodePrompt("Reply with the single word TWO-DONE.") },
    { id: "three", category: "quick", dependsOn: ["one", "two"], prompt: nodePrompt("Reply with the single word THREE-DONE.") },
  ],
} as const

// 노드 세션은 parentID가 없으므로 노드가 끝날 때 부모가 깨지 않는다. run이 끝날 때 부모에 synthetic 메시지 하나가 들어가 한 번만 깬다(결정 Q3).
export async function e98(host: QaHost) {
  // given: 모델이 run을 시작하고 기다리지 않고 턴을 끝낸다
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  await host.prompt(session, startText(DEFINITION))
  const cursor = feed.events.length

  // when: run이 끝나고, 깨어난 부모의 턴이 끝난다
  const run = await waitForRun(host, "run", (item) => item.runKey === "e98-wake" && item.status === "completed")
  await feed.wait("session.execution.succeeded", { after: cursor, match: (event) => (event as { data?: { sessionID?: string } }).data?.sessionID === session.sessionID })
  await host.idle(session)

  // then: 깨우기 메시지는 run의 끝남·멈춤 사건 하나마다 하나이고, 노드마다 오지 않는다. 깨어난 모델이 검증 지시문에 따라
  // run을 amend하면 run이 다시 끝나 두 번째 깨우기가 온다(실측 E98 시도: seq 19와 38). 그래서 개수를 사건 기록과 맞춘다.
  const messages = await host.transcript(session, "parent")
  const wakes = messages.filter((message) => message.type === "synthetic" && message.metadata?.runId === run.runId)
  const wakeSeqs = wakes.map((message) => message.type === "synthetic" ? message.metadata?.seq : undefined)
  const settles = (await runEvents(host, run.runId)).filter((event) =>
    ["dag.run.completed", "dag.run.failed", "dag.run.cancelled", "dag.run.paused"].includes(event.type)).map((event) => event.seq)
  const starts = feed.events.slice(cursor).filter((event) => event.type === "session.execution.started" &&
    (event as { data?: { sessionID?: string } }).data?.sessionID === session.sessionID)
  host.observations.wakes = wakes
  host.observations.wakeSeqs = wakeSeqs
  host.observations.settleSeqs = settles
  host.observations.parentExecutionsAfterStart = starts.length
  check(wakes.length >= 1, "the run's end did not wake the parent")
  check(new Set(wakeSeqs).size === wakeSeqs.length, `a run event woke the parent twice: ${JSON.stringify(wakeSeqs)}`)
  check(JSON.stringify([...wakeSeqs].sort()) === JSON.stringify([...settles].sort()),
    `wakes ${JSON.stringify(wakeSeqs)} do not match the run's settle events ${JSON.stringify(settles)}`)
  check(starts.length <= wakes.length, `the parent ran ${starts.length} times for ${wakes.length} wakes`)
  check(!JSON.stringify(messages).includes("<background-result"), "a node completion reached the parent as a background result")
}
