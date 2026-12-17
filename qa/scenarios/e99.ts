import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { nodePrompt, runEvents, startText, waitForRun } from "./workflow-support.ts"

const IDS = ["n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"]
const DEFINITION = {
  key: "e99-slots",
  name: "E99 slots",
  nodes: IDS.map((id) => ({
    id, category: "quick",
    prompt: nodePrompt(`Run the shell command \`sleep 12\` with your shell tool, then reply with the single word ${id.toUpperCase()}-DONE.`),
  })),
} as const

/** 사건 순서대로 실행 중인 노드 수의 최댓값이다. */
export function peakRunning(events: readonly { readonly type: string; readonly [key: string]: unknown }[]): number {
  const running = new Set<string>()
  let peak = 0
  for (const event of events) {
    if (event.type !== "dag.node.transitioned" || typeof event.nodeId !== "string") continue
    if (event.to === "running") running.add(event.nodeId)
    else running.delete(event.nodeId)
    peak = Math.max(peak, running.size)
  }
  return peak
}

// 노드 8개가 모두 바로 시작할 수 있어도 같은 모델의 실행 중 노드는 5개를 넘지 않는다(결정 Q4, `task.default_concurrency` 기본 5).
export async function e99(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  // when: 모델이 독립 노드 8개의 run을 시작한다
  await host.prompt(session, startText(DEFINITION))
  const run = await waitForRun(host, "run", (item) => item.runKey === "e99-slots" && item.status === "completed", 480_000)

  // then: 실행 중인 노드는 최대 5개였고, 5개까지는 함께 실행했다
  const events = await runEvents(host, run.runId)
  const peak = peakRunning(events)
  host.observations.peakRunning = peak
  host.observations.transitions = events.filter((event) => event.type === "dag.node.transitioned").map((event) => [event.seq, event.nodeId, event.to])
  check(peak === 5, `expected at most and exactly 5 nodes running at once, peak was ${peak}`)
  check(run.nodes.every((item) => item.state === "completed"), "a node did not complete")
}
