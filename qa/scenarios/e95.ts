import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { node, nodePrompt, nodeSessionWith, runEvents, startText, waitForRun } from "./workflow-support.ts"

const DEFINITION = {
  key: "e95-send",
  name: "E95 send",
  nodes: [
    { id: "fast", category: "quick", prompt: nodePrompt("Reply with the single word FAST-DONE.") },
    { id: "slow", category: "quick", prompt: nodePrompt("Run the shell command `sleep 90` with your shell tool, then reply with the single word SLOW-DONE.") },
  ],
} as const
const STEER = "Also add the word BANANA to your final reply."
const REVIVE = "Reply with the single word FAST-AGAIN."

function sendText(runId: string, nodeId: string, message: string) {
  return `Call the workflow tool exactly once with action "send", run_id ${JSON.stringify(runId)}, node_id ${JSON.stringify(nodeId)} and message ${JSON.stringify(message)}. Then end your turn without any other tool call.`
}

// 실행 중인 노드에 send하면 steer, 끝난 노드에 send하면 revive이다(W12). 끝난 노드 세션은 이전 맥락을 가진 채 이어 간다.
// 엔진은 끝난 run의 노드에는 send를 받지 않는다(`node-send-revive.ts`: "already completed ... Amend the definition or start a new run").
// 그래서 slow가 아직 도는 동안 먼저 끝난 fast를 되살리고, 그다음 slow를 steer한다.
export async function e95(host: QaHost) {
  // given: fast는 끝났고 slow는 실행 중이다
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  await host.prompt(session, startText(DEFINITION))
  const midway = await waitForRun(host, "midway", (item) => item.runKey === "e95-send" &&
    node(item, "fast").state === "completed" && node(item, "slow").state === "running")

  // when: 끝난 fast에 보낸다
  await host.prompt(session, sendText(midway.runId, "fast", REVIVE))
  await waitForRun(host, "revived", (item) => item.runId === midway.runId &&
    node(item, "fast").state === "completed" && (node(item, "fast").output?.includes("FAST-AGAIN") ?? false))

  // when: 아직 실행 중인 slow에 보낸다
  await host.prompt(session, sendText(midway.runId, "slow", STEER))
  const settled = await waitForRun(host, "settled", (item) => item.runId === midway.runId && item.status === "completed")

  // then: 사건 기록의 전달 종류가 revive와 steer이고, slow는 같은 실행에서 steer를 받았다
  const steered = (await runEvents(host, settled.runId)).filter((event) => event.type === "dag.node.steered")
  host.observations.steered = steered
  check(steered.some((event) => event.nodeId === "fast" && event.delivery === "revive"), "fast was not revived")
  check(steered.some((event) => event.nodeId === "slow" && event.delivery === "steer"), "slow was not steered")
  check(node(settled, "slow").output?.includes("BANANA"), `slow output lacks BANANA: ${node(settled, "slow").output}`)

  // then: fast 세션에 이전 대화와 새 메시지가 있다
  const { messages } = await nodeSessionWith(host, "FAST-DONE", "fastSession")
  const text = JSON.stringify(messages)
  check(text.includes("FAST-DONE") && text.includes(REVIVE) && text.includes("FAST-AGAIN"), "the fast session lacks its earlier turn or the revive turn")
}
