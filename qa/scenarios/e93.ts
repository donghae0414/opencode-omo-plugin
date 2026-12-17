import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { nodePrompt, runs, startText, waitForRun, workflowOutputs, workflowSessions } from "./workflow-support.ts"

const DEFINITION = {
  key: "e93-reuse",
  name: "E93 reuse",
  nodes: [{ id: "only", category: "quick", prompt: nodePrompt("Reply with the single word REUSE-DONE.") }],
} as const

// 같은 key와 같은 정의로 다시 start하면 기존 run을 돌려주고(reused: true) 새 노드 세션을 만들지 않는다(W5).
export async function e93(host: QaHost) {
  // given: run 하나가 끝났다
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  await host.prompt(session, startText(DEFINITION))
  const first = await waitForRun(host, "firstRun", (item) => item.runKey === "e93-reuse" && item.status === "completed")
  const before = await workflowSessions(host)

  // when: 같은 정의로 다시 시작한다
  await host.prompt(session, startText(DEFINITION))

  // then: 두 번째 결과는 같은 run의 재사용이다
  const outputs = (await workflowOutputs(host, session, "parent")).filter((text) => text.includes(first.runId))
  host.observations.outputs = outputs
  const reused = (text: string) => text.includes(`Reused dag run ${first.runId}`) ||
    (text.includes('\\"reused\\":true') && text.includes('\\"kind\\":\\"started\\"'))
  check(outputs.some(reused), "the second start did not reuse the run")

  // then: run과 노드 세션이 늘지 않았다
  const all = await runs(host)
  const after = await workflowSessions(host)
  host.observations.counts = { runs: all.length, sessionsBefore: before.length, sessionsAfter: after.length }
  check(all.length === 1, `expected one run, found ${all.length}`)
  check(after.length === before.length, "the reused start created a node session")
}
