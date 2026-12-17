import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { dagRoot, node, nodePrompt, runEvents, startText, waitForRun, workflowSessions } from "./workflow-support.ts"

export const E92_DEFINITION = {
  key: "e92-diamond",
  name: "E92 diamond",
  nodes: [
    { id: "a", category: "quick", prompt: nodePrompt("Reply with the single word A-DONE.") },
    { id: "b", category: "quick", prompt: nodePrompt("Reply with the single word B-DONE.") },
    { id: "c", category: "quick", dependsOn: ["a", "b"], prompt: nodePrompt("Reply with the single word C-DONE.") },
  ],
} as const

/** 그래프의 노드가 시작한 seq와 끝난 seq이다. */
export function nodeSpans(events: readonly { readonly type: string; readonly seq: number; readonly [key: string]: unknown }[]) {
  const spans = new Map<string, { started?: number; completed?: number }>()
  for (const event of events) {
    if (event.type !== "dag.node.transitioned" || typeof event.nodeId !== "string") continue
    const span = spans.get(event.nodeId) ?? {}
    if (event.to === "running" && span.started === undefined) span.started = event.seq
    if (event.to === "completed") span.completed = event.seq
    spans.set(event.nodeId, span)
  }
  return spans
}

// 모델이 `workflow`로 노드 3개(a, b는 독립, c는 a·b에 의존)를 시작한다. 실제 서버에서 의존 순서, 병렬 시작, 저장소 파일, 노드 세션을 본다.
export async function e92(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  // when: 모델이 run을 시작하고 끝날 때까지 기다린다
  await host.prompt(session, startText(E92_DEFINITION, `Then call the workflow tool again with action "wait", the run_id from the start result, and detach false. Then end your turn without any other tool call.`))
  const run = await waitForRun(host, "run", (item) => item.runKey === "e92-diamond" && item.status === "completed")

  // then: 노드 3개가 끝났고 각 노드의 출력이 있다
  for (const [id, word] of [["a", "A-DONE"], ["b", "B-DONE"], ["c", "C-DONE"]] as const) {
    const item = node(run, id)
    check(item.state === "completed", `node ${id} is ${item.state}`)
    check(item.output?.includes(word), `node ${id} output lacks ${word}: ${item.output}`)
  }

  // then: a와 b는 둘 다 시작한 뒤에 끝났고, c는 a와 b가 끝난 뒤에 시작했다
  const events = await runEvents(host, run.runId)
  host.observations.events = events.map((event) => ({ seq: event.seq, type: event.type, nodeId: event.nodeId, to: event.to }))
  const spans = nodeSpans(events)
  const [a, b, c] = ["a", "b", "c"].map((id) => spans.get(id))
  check(a?.started !== undefined && a.completed !== undefined && b?.started !== undefined && b.completed !== undefined && c?.started !== undefined,
    `node spans are incomplete: ${JSON.stringify([...spans])}`)
  check(Math.max(a.started, b.started) < Math.min(a.completed, b.completed), "a and b did not run at the same time")
  check(c.started > a.completed && c.started > b.completed, "c started before a and b completed")

  // then: 저장소에 run, 이벤트, 결과 파일이 있다
  const root = await dagRoot(host)
  check(root !== undefined, "the workflow store does not exist")
  const files = {
    runs: await readdir(join(root, "runs")),
    events: await readdir(join(root, "events")),
    results: await readdir(join(root, "results", run.runId)),
  }
  host.observations.storeRoot = root.slice(host.env.home.length)
  host.observations.files = files
  check(files.runs.includes(`${run.runId}.json`) && files.events.includes(`${run.runId}.jsonl`), "the run or event file is missing")
  check(["a.txt", "b.txt", "c.txt"].every((name) => files.results.includes(name)), "a node result file is missing")

  // then: 노드마다 parentID 없는 opencode 세션이 하나씩 이 서버에 있다(실행 방식은 하나: 서버 세션)
  const sessions = await workflowSessions(host)
  host.observations.nodeSessions = sessions.map((item) => ({ id: item.id, parentID: item.parentID, agent: item.agent, metadata: item.metadata }))
  check(sessions.length === 3, `expected 3 workflow node sessions, found ${sessions.length}`)
  check(sessions.every((item) => item.parentID === undefined), "a workflow node session has a parentID")
}
