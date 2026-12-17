import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { E34_CONFIG } from "./e34.ts"
import { nodePrompt, waitForRun, workflowCalls } from "./workflow-support.ts"

// opencode `full_codemode` 실험 플래그로 플러그인 도구를 Code Mode 카탈로그에 넣는다(E42와 같다).
export const E101_CONFIG = { ...E34_CONFIG, experimental: { full_codemode: true } }
const DEFINITION = {
  key: "e101-codemode",
  name: "E101 codemode",
  nodes: [
    { id: "x", category: "quick", prompt: nodePrompt("Reply with the single word X-DONE.") },
    { id: "y", category: "quick", dependsOn: ["x"], prompt: nodePrompt("Reply with the single word Y-DONE.") },
  ],
} as const

// Code Mode `execute` 프로그램 안에서 `workflow`를 start하고 wait(detach false)한다. 직접 호출과 같은 결과가 프로그램에 온다(결정 Q2).
export async function e101(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  // when: 모델이 execute 프로그램 하나로 start와 wait를 부른다
  await host.prompt(session, `Use the execute tool exactly once. In that one program, call the workflow tool with action "start" and this exact definition: ${JSON.stringify(DEFINITION)}; then call the workflow tool with action "wait", the run_id from the start result, and detach false; then return the wait result unchanged. Do not call the workflow tool outside the program. After the execute call returns, end your turn.`)
  const run = await waitForRun(host, "run", (item) => item.runKey === "e101-codemode" && item.status === "completed")

  // then: 부모는 workflow를 직접 부르지 않았고, execute 결과에 wait의 완료 결과가 있다
  const direct = await workflowCalls(host, session, "parent")
  check(direct.length === 0, `the model called workflow directly ${direct.length} times`)
  const messages = host.transcripts.parent ?? []
  const executes = messages.flatMap((message) => message.type === "assistant" ? message.content.flatMap((part) =>
    part.type === "tool" && part.name === "execute" && part.state.status === "completed" ? [JSON.stringify(part.state.content)] : []) : [])
  host.observations.executeOutputs = executes
  // Code Mode 프로그램은 직접 호출의 구조화 결과(`details`)를 받는다(실측 E93: `{"kind":"started",...}`). wait 결과는 kind waited와 끝난 run이다.
  check(executes.some((text) => text.includes(run.runId) && text.includes('\\"kind\\":\\"waited\\"') && text.includes('\\"status\\":\\"completed\\"')),
    "the execute result lacks the waited result of the completed run")
}
