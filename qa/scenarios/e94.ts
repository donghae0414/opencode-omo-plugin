import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { node, nodePrompt, startText, waitForRun } from "./workflow-support.ts"

const FIXED_PROMPT = nodePrompt("Reply with the single word FLAKY-FIXED.")
const DEFINITION = {
  key: "e94-retry",
  name: "E94 retry",
  nodes: [
    { id: "ok", category: "quick", prompt: nodePrompt("Reply with the single word OK-DONE.") },
    // QA 프로브는 노드 세션의 요청에 이 표시가 있으면 400 오류로 답한다(qa/probe/index.ts). 이 노드는 실패한다.
    { id: "flaky", category: "quick", prompt: nodePrompt("Reply with the single word E94-FAIL-MARKER.") },
    { id: "after", category: "quick", dependsOn: ["flaky"], prompt: nodePrompt("Reply with the single word AFTER-DONE.") },
  ],
} as const

// 실패한 노드의 의존 노드는 skipped가 된다. 고친 프롬프트로 retry하면 실패한 노드와 그 하위만 다시 실행하고 끝난 노드는 다시 실행하지 않는다(W6).
export async function e94(host: QaHost) {
  // given: 노드 하나가 실패한 run
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()
  await host.prompt(session, startText(DEFINITION))
  const failed = await waitForRun(host, "failedRun", (item) => item.runKey === "e94-retry" &&
    ["failed", "completed"].includes(item.status) && item.nodes.every((entry) => !["pending", "running", "blocked"].includes(entry.state)))
  check(node(failed, "flaky").state === "failed", `flaky is ${node(failed, "flaky").state}`)
  check(node(failed, "after").state === "skipped", `after is ${node(failed, "after").state}`)
  check(node(failed, "ok").state === "completed", `ok is ${node(failed, "ok").state}`)
  const okTask = node(failed, "ok").taskId

  // when: 모델이 고친 프롬프트로 flaky를 retry하고 끝날 때까지 기다린다
  await host.prompt(session, `Call the workflow tool exactly once with action "retry", run_id ${JSON.stringify(failed.runId)}, node_ids ["flaky"] and prompt ${JSON.stringify(FIXED_PROMPT)}. Then call the workflow tool with action "wait", the same run_id and detach false. Then end your turn without any other tool call.`)
  const done = await waitForRun(host, "retriedRun", (item) => item.runId === failed.runId && item.status === "completed")

  // then: flaky와 after가 끝났고, ok는 같은 task 그대로이다
  check(node(done, "flaky").state === "completed" && node(done, "flaky").output?.includes("FLAKY-FIXED"), "flaky did not complete with the fixed prompt")
  check(node(done, "after").state === "completed", `after is ${node(done, "after").state}`)
  check(node(done, "ok").taskId === okTask && node(done, "ok").attempt === node(failed, "ok").attempt, "the completed ok node ran again")
  check((node(done, "flaky").execAttempt ?? 0) > (node(failed, "flaky").execAttempt ?? 0), "flaky did not get a new exec attempt")
}
