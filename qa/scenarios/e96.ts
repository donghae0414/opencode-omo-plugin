import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { node, nodePrompt, startText, waitForRun } from "./workflow-support.ts"

const nodes = (middle: string) => [
  { id: "first", category: "quick", prompt: nodePrompt("Reply with the single word FIRST-DONE.") },
  { id: "middle", category: "quick", dependsOn: ["first"], prompt: nodePrompt(`Reply with the single word ${middle}.`) },
  { id: "last", category: "quick", dependsOn: ["middle"], prompt: nodePrompt("Reply with the single word LAST-DONE.") },
]
const ORIGINAL = { key: "e96-amend", name: "E96 amend", nodes: nodes("MIDDLE-ONE") }
const AMENDED = { key: "e96-amend", name: "E96 amend", nodes: nodes("MIDDLE-TWO") }

// 끝난 run에 노드 하나를 바꾼 정의로 amend하면 바뀐 노드와 그 하위만 다시 실행한다(W5).
export async function e96(host: QaHost) {
  // given: first -> middle -> last가 끝난 run
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  await host.prompt(session, startText(ORIGINAL))
  const before = await waitForRun(host, "before", (item) => item.runKey === "e96-amend" && item.status === "completed")

  // when: middle의 프롬프트만 바꾸어 amend한다
  await host.prompt(session, `Call the workflow tool exactly once with action "amend", run_id ${JSON.stringify(before.runId)} and this exact definition: ${JSON.stringify(AMENDED)}. Then call the workflow tool with action "wait", the same run_id and detach false. Then end your turn without any other tool call.`)
  const after = await waitForRun(host, "after", (item) => item.runId === before.runId && item.status === "completed" &&
    (node(item, "middle").output?.includes("MIDDLE-TWO") ?? false))

  // then: first는 다시 실행하지 않았고 middle과 last는 새 task로 다시 실행했다
  check(node(after, "first").taskId === node(before, "first").taskId, "the unchanged first node ran again")
  check(node(after, "middle").taskId !== node(before, "middle").taskId, "the amended middle node did not run again")
  check(node(after, "last").taskId !== node(before, "last").taskId, "the downstream last node did not run again")
  check(node(after, "last").state === "completed", `last is ${node(after, "last").state}`)
}
