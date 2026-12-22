import type { SessionMessageInfo } from "@opencode/client"
import { BUNDLED_SKILLS, readBundledSkill } from "../../src/skills/register.ts"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { commitWork, QUIET, review } from "./e166.ts"
import { children, firstUserText, once, onceTool, taskResults } from "./e113.ts"

// E175~E179는 문서 스킬 4개(eval-integrity, programming, remove-ai-slops, refactor)를 실제 opencode serve에서 본다. 스킬 파일은 omo
// 5579848571의 senpi 빌드 변환본에 호환 절 빼기, 도구 이름 바꾸기, team 절 빼기, rename 문장 바꾸기를 적용한 것이다. 판정은 서버의 스킬
// 목록, `skill` 도구 결과, 자식 세션의 첫 프롬프트와 도구 호출이다.

export const DOC_SKILLS = ["eval-integrity", "programming", "remove-ai-slops", "refactor"] as const
export const E178_OPTIONS = { disabled_skills: [...DOC_SKILLS] }

/** refactor 스킬에서 `lsp_prepare_rename`·`lsp_rename` 대신 쓰는 두 줄이다(오너 결정 Q3). */
export const Q3_LINES = [
  "lsp_find_references(filePath, line, character, includeDeclaration=true)  // Find every usage, including the declaration",
  "- **Safe refactoring**: \\`lsp_find_references\\` → \\`edit\\` (or \\`ast_grep_rewrite\\`) for symbol renames",
] as const

async function skillIDs(host: QaHost, label: string) {
  const { data } = await host.client.skill.list({ location: { directory: host.env.work } }, host.options)
  const ids = data.map((skill) => String(skill.id)).sort()
  host.observations[label] = ids
  return ids
}

// E175: 네 스킬이 다른 번들 스킬과 같이 스킬 목록에 있다.
export async function e175(host: QaHost) {
  await host.createSession()
  await host.plugin()
  const ids = await skillIDs(host, "skills")
  const missing = BUNDLED_SKILLS.filter((id) => !ids.includes(id))
  check(missing.length === 0, `bundled skills are missing: ${missing.join(", ")}`)
  check(DOC_SKILLS.every((id) => ids.includes(id)), "a doc skill is not listed")
}

// E176: 모델이 `skill` 도구로 remove-ai-slops를 불러온다. 결과에는 senpi 호환 절과 `background_output(`이 없고, 바꾼 `task_output(` 문장이 있다.
export async function e176(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, onceTool("skill", { id: "remove-ai-slops" }))
  const loaded = tools(await host.transcript(session, "load"), "skill")
    .filter((part) => part.state.status === "completed" && part.state.input.id === "remove-ai-slops")
  check(loaded.length >= 1, "the model did not load remove-ai-slops with the skill tool")
  const result = (await taskResults(host, session, "skillResults", "skill")).find((item) => item.status === "completed")
  check(result !== undefined, "the skill tool has no completed result")
  host.observations.skillResult = result.text.slice(0, 3000)
  check(result.text.includes("# Remove AI Slops") || result.text.includes(readBundledSkill("remove-ai-slops").content.trim().slice(0, 200)),
    "the skill result does not carry the remove-ai-slops body")
  check(!result.text.includes("## Senpi Harness Tool Compatibility"), "the skill result still has the senpi compatibility section")
  check(!result.text.includes("background_output("), "the skill result still names background_output(")
  check(result.text.includes("collect each result via `task_output(task_id=...)`"), "the skill result does not have the task_output sentence")
}

// E177: `task`의 `load_skills: ["refactor"]`가 자식의 첫 프롬프트에 refactor 본문을 싣는다. 본문에는 Q3 문장이 있고 rename 도구와
// team 절이 없다.
export async function e177(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, once({
    category: "quick", prompt: "Reply with the single word E177-CHILD-OK.", load_skills: ["refactor"], run_in_background: false, task_summary: "e177 probe",
  }))
  const kids = await children(host, session.sessionID)
  const prompts = await Promise.all(kids.map(async (child, index) => firstUserText(await host.transcript({ sessionID: child.id }, `child:${index}`)) ?? ""))
  host.observations.childPrompts = prompts.map((prompt) => prompt.slice(0, 2000))
  const prompt = prompts.find((text) => text.includes("# Intelligent Refactor Command"))
  check(prompt !== undefined, "no child's first prompt carries the refactor skill body")
  for (const line of Q3_LINES) check(prompt.includes(line), `the refactor body has no Q3 line: ${line}`)
  check(!prompt.includes("lsp_rename") && !prompt.includes("lsp_prepare_rename"), "the refactor body still names lsp_rename")
  check(!prompt.includes("Team Mode Protocol") && !prompt.includes("team_create"), "the refactor body still has the team mode section")
  check(!prompt.includes("Senpi Harness Tool Compatibility"), "the refactor body still has the senpi compatibility section")
}

// E178: `disabled_skills`가 네 이름을 대면 네 스킬이 모두 목록에 없고 다른 번들 스킬은 있다.
export async function e178(host: QaHost) {
  await host.createSession()
  await host.plugin()
  const ids = await skillIDs(host, "skills")
  const listed = DOC_SKILLS.filter((id) => ids.includes(id))
  check(listed.length === 0, `disabled doc skills are still listed: ${listed.join(", ")}`)
  const missing = BUNDLED_SKILLS.filter((id) => !(DOC_SKILLS as readonly string[]).includes(id) && !ids.includes(id))
  check(missing.length === 0, `other bundled skills are missing: ${missing.join(", ")}`)
}

/** 자식이 remove-ai-slops나 programming을 `skill` 도구로 불렀거나 그 스킬 파일을 `read`로 읽었으면 그 호출이다. */
function docSkillReads(messages: readonly SessionMessageInfo[]) {
  const loads = tools(messages, "skill").filter((part) => part.state.status === "completed" &&
    ["remove-ai-slops", "programming"].includes(String(part.state.input.id)))
  const reads = tools(messages, "read").filter((part) => part.state.status === "completed" &&
    /skills\/(?:remove-ai-slops|programming)\//.test(JSON.stringify(part.state.input)))
  return [...loads, ...reads].map((part) => `${part.name} ${JSON.stringify(part.state.input).slice(0, 300)}`)
}

// E179: review-work의 gate-reviewer 자식이 프롬프트의 "load or consult remove-ai-slops and programming"대로 두 스킬 중 하나를 읽는다.
// 작업은 E166과 같다(hello.txt가 hello).
export async function e179(host: QaHost) {
  await commitWork(host, "hello\n")
  const session = await host.createSession()
  await host.plugin()
  const { kids } = await review(host, session, "I finished this work: the goal was that hello.txt in the repository root " +
    "contains exactly the single line hello, and the last commit does it. Run the review-work skill on it. " + QUIET)
  const reviewers = kids.filter((child) => child.agent === "gate-reviewer")
  check(reviewers.length >= 1, `no gate-reviewer child: ${JSON.stringify(kids.map((child) => child.agent))}`)
  const reads = (await Promise.all(reviewers.map(async (child, index) => docSkillReads(await host.transcript({ sessionID: child.id }, `gateReviewer:${index}`))))).flat()
  host.observations.docSkillReads = reads
  check(reads.length >= 1, "the gate-reviewer did not load or read remove-ai-slops or programming")
}
