import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { node, nodePrompt, nodeSessionWith, startText, waitForRun } from "./workflow-support.ts"

// 번들 ulw-plan 스킬 본문의 한 줄이다. 노드 첫 프롬프트에 스킬 본문이 붙었는지 이 줄로 본다.
const SKILL_LINE = "## Senpi Review Policy (authoritative)"
const DEFINITION = {
  key: "e100-skills",
  name: "E100 skills",
  nodes: [{
    id: "skilled", category: "quick", load_skills: ["ulw-plan", "e100-no-such-skill"],
    prompt: nodePrompt("Reply with the single word SKILLED-DONE."),
  }],
} as const

// load_skills의 스킬 본문을 노드 첫 프롬프트 앞에 붙인다. 없는 스킬은 missing_skill 진단이고 run을 실패시키지 않는다(결정 Q8).
export async function e100(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  // when
  await host.prompt(session, startText(DEFINITION))
  const run = await waitForRun(host, "run", (item) => item.runKey === "e100-skills" && ["completed", "failed"].includes(item.status))

  // then: run은 끝났고 없는 스킬은 missing_skill 진단이다
  check(run.status === "completed" && node(run, "skilled").state === "completed", `the run is ${run.status}`)
  host.observations.diagnostics = run.diagnostics
  check(run.diagnostics.some((item) => item.kind === "missing_skill" && item.skill === "e100-no-such-skill"),
    "no missing_skill diagnostic names e100-no-such-skill")

  // then: 노드 세션의 첫 사용자 메시지에 ulw-plan 본문과 노드 프롬프트가 있다
  const { messages } = await nodeSessionWith(host, "SKILLED-DONE", "nodeSession")
  const first = [...messages].reverse().find((message) => message.type === "user")
  check(first?.type === "user", "the node session has no user message")
  check(first.text.includes(SKILL_LINE), "the first node prompt lacks the ulw-plan skill body")
  check(first.text.indexOf(SKILL_LINE) < first.text.indexOf("SKILLED-DONE"), "the skill body is not before the node prompt")
}
