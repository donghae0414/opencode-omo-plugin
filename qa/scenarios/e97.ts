import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { node, nodePrompt, runEvents, startText, waitForRun } from "./workflow-support.ts"

const DEFINITION = {
  key: "e97-restart",
  name: "E97 restart",
  nodes: [
    { id: "first", category: "quick", prompt: nodePrompt("Reply with the single word FIRST-DONE.") },
    { id: "long", category: "quick", dependsOn: ["first"], prompt: nodePrompt("Run the shell command `sleep 20` with your shell tool, then reply with the single word LONG-DONE.") },
  ],
} as const

// 노드가 실행 중일 때 `opencode serve`를 멈추고 다시 시작한다. run은 멈추었다가 다시 이어 가서 끝나고, 끝났던 노드는 다시 실행하지 않는다(결정 Q6).
// 실측(qa/workflow-observe.ts): opencode는 플러그인이 시작한 세션 실행을 재시작 뒤 잇지 않는다. 그래서 끊긴 노드는 플러그인이 다시 프롬프트한다.
export async function e97(host: QaHost) {
  // given: first가 끝났고 long이 실행 중이다
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  await host.prompt(session, startText(DEFINITION))
  const midway = await waitForRun(host, "midway", (item) => item.runKey === "e97-restart" &&
    node(item, "first").state === "completed" && node(item, "long").state === "running")
  const firstTask = node(midway, "first").taskId

  // when: 서버를 정상 종료하고 다시 시작한다. 플러그인은 이 프로젝트에서 다시 로드된다
  await host.restart({ graceful: true })
  await host.plugin()
  const done = await waitForRun(host, "done", (item) => item.runId === midway.runId && item.status === "completed", 360_000)

  // then: run은 멈춤과 재개를 거쳐 끝났고, first는 다시 실행하지 않았고, long은 LONG-DONE으로 끝났다
  const events = await runEvents(host, done.runId)
  host.observations.events = events.map((event) => ({ seq: event.seq, type: event.type, nodeId: event.nodeId, to: event.to, reason: event.reason }))
  const paused = events.findIndex((event) => event.type === "dag.run.paused")
  const resumed = events.findIndex((event) => event.type === "dag.run.resumed")
  check(paused >= 0 && resumed > paused, "the run did not pause and then resume around the restart")
  check(node(done, "first").taskId === firstTask && node(done, "first").attempt === node(midway, "first").attempt, "the completed first node ran again")
  check(node(done, "long").state === "completed" && node(done, "long").output?.includes("LONG-DONE"), "long did not complete after the restart")
}
