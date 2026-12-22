import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { BUNDLED_SKILLS, readBundledSkill } from "../../src/skills/register.ts"
import { ULTRAWORK_DIRECTIVE } from "../../src/ultrawork/directive.ts"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { children, firstUserText, once } from "./e113.ts"

// E168~E173은 플러그인 옵션 `disabled_skills`와 `enabled_skills`(omo `bundled-skills/index.ts`, senpi `allowedSkills`)를 실제 opencode
// serve에서 본다. 판정은 서버의 스킬 목록(`skill.list`), 명령 목록(`command.list`), 서버 로그, 자식 세션의 첫 프롬프트, 프로브가 본 요청이다.

export const E168_OPTIONS = { disabled_skills: ["review-work", "git-master"] }
export const E169_OPTIONS = { disabled_skills: ["ulw-plan"] }
export const E170_OPTIONS = { disabled_skills: "ulw-plan" }
export const E171_OPTIONS = { enabled_skills: ["ultrawork", "ulw-plan"], disabled_skills: ["ulw-plan"] }
export const E172_OPTIONS = { disabled_skills: ["ultrawork"] }
export const E173_OPTIONS = { enabled_skills: [] }

/** 플러그인보다 나중에 들어오는 프로젝트 스킬이다(opencode `core/src/plugin/internal.ts`의 `post`). */
const PROJECT_SKILL = "e171-project"

async function skillIDs(host: QaHost, label: string) {
  const { data } = await host.client.skill.list({ location: { directory: host.env.work } }, host.options)
  const ids = data.map((skill) => String(skill.id)).sort()
  host.observations[label] = ids
  return ids
}

async function skillCommands(host: QaHost, label: string) {
  const { data } = await host.client.command.list({ location: { directory: host.env.work } }, host.options)
  const names = data.map((command) => command.name).filter((name) => name.startsWith("ulw-")).sort()
  host.observations[label] = names
  return names
}

/**
 * 허용 목록은 플러그인 뒤에 들어온 스킬을 `skill.updated` 뒤에 지운다(`src/skills/register.ts`). 그래서 목록이 기대와 같아질 때까지 다시 읽고,
 * 기한 안에 같아지지 않으면 마지막 목록으로 실패한다.
 */
async function settledSkills(host: QaHost, expected: readonly string[], label: string) {
  const ids = await until(async () => {
    const ids = await skillIDs(host, label)
    return JSON.stringify(ids) === JSON.stringify(expected) ? ids : undefined
  }, 30_000, host.options.signal)
  return ids ?? await skillIDs(host, label)
}

// E168: `disabled_skills`는 이름을 댄 번들 스킬만 숨긴다. `git-master`는 omo 별칭 표처럼 `git`으로 읽는다(아직 `git` 번들 스킬은 없다).
// opencode 내장 스킬은 그대로 있다.
export async function e168(host: QaHost) {
  await host.createSession()
  await host.plugin()
  const ids = await skillIDs(host, "skills")
  check(!ids.includes("review-work"), "review-work is still listed")
  const missing = BUNDLED_SKILLS.filter((id) => id !== "review-work" && !ids.includes(id))
  check(missing.length === 0, `other bundled skills are missing: ${missing.join(", ")}`)
  check(ids.includes("opencode") && ids.includes("report"), "the opencode built-in skills are missing")
}

// E169: 숨긴 `ulw-plan`의 명령은 없고 `/ulw-execute`는 있다. omo task 스킬 로더처럼 `load_skills`는 숨긴 번들 스킬도 싣는다(X24).
export async function e169(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const ids = await skillIDs(host, "skills")
  check(!ids.includes("ulw-plan") && ids.includes("ulw-execute"), "the skill list does not hide only ulw-plan")
  const commands = await skillCommands(host, "commands")
  check(JSON.stringify(commands) === JSON.stringify(["ulw-execute"]), `unexpected skill commands: ${commands.join(", ")}`)
  await host.prompt(session, once({
    category: "quick", prompt: "Reply with the single word E169-CHILD-OK.", load_skills: ["ulw-plan"], run_in_background: false, task_summary: "e169 probe",
  }))
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  const prompt = firstUserText(await host.transcript({ sessionID: child.id }, "child")) ?? ""
  host.observations.childPrompt = prompt.slice(0, 2000)
  const body = readBundledSkill("ulw-plan").content.trim().slice(0, 400)
  check(prompt.includes(body), "the child's first prompt does not carry the ulw-plan skill body")
}

// E170: 문자열 값은 서버 로그에 보고하고 빈 목록으로 읽는다. 그래서 모든 번들 스킬이 있다.
export async function e170(host: QaHost) {
  await host.createSession()
  await host.plugin()
  const ids = await skillIDs(host, "skills")
  const missing = BUNDLED_SKILLS.filter((id) => !ids.includes(id))
  check(missing.length === 0, `bundled skills are missing: ${missing.join(", ")}`)
  const log = await readFile(host.env.serverLog, "utf8")
  const reported = log.split("\n").filter((line) => line.includes('option \\"disabled_skills\\" must be an array') || line.includes('option "disabled_skills" must be an array'))
  host.observations.reported = reported.map((line) => line.slice(0, 500))
  check(reported.length >= 1, "the server log has no report for the malformed disabled_skills")
}

// E171: `enabled_skills`에서 `disabled_skills`를 뺀 목록(`ultrawork`)만 남는다. opencode 내장 스킬과 플러그인 뒤에 들어오는 프로젝트 스킬도
// 지운다. 숨긴 스킬의 명령도 없다.
export async function e171(host: QaHost) {
  const skill = join(host.env.work, ".opencode", "skills", PROJECT_SKILL)
  await mkdir(skill, { recursive: true })
  await writeFile(join(skill, "SKILL.md"), `---\nname: ${PROJECT_SKILL}\ndescription: E171 project skill\n---\nE171 project skill body\n`)
  await host.createSession()
  await host.plugin()
  const ids = await settledSkills(host, ["ultrawork"], "skills")
  check(JSON.stringify(ids) === JSON.stringify(["ultrawork"]), `the skill list is not only ultrawork: ${ids.join(", ")}`)
  const commands = await skillCommands(host, "commands")
  check(commands.length === 0, `skill commands are still registered: ${commands.join(", ")}`)
}

// E172: `ultrawork` 스킬을 숨겨도 키워드 훅은 지시문을 넣는다(X25). 지시문은 스킬 목록이 아니라 플러그인 안의 스킬 파일에서 읽는다.
export async function e172(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const ids = await skillIDs(host, "skills")
  check(!ids.includes("ultrawork"), "ultrawork is still listed")
  await host.prompt(session, "ulw harness check: reply OK and call no tools.")
  const requests = await host.contexts(session, "requests")
  const last = requests.at(-1)
  check(last !== undefined, "no request was probed")
  const directive = last.messages.some((message) => message.role === "user" && message.length === ULTRAWORK_DIRECTIVE.length &&
    message.head === ULTRAWORK_DIRECTIVE.slice(0, 80))
  check(directive, "the ulw prompt was not preceded by the ultrawork directive")
}

// E173: 빈 `enabled_skills`는 설정하지 않은 것과 다르다. 어떤 스킬도 목록에 없고 스킬 명령도 없다.
export async function e173(host: QaHost) {
  await host.createSession()
  await host.plugin()
  const ids = await settledSkills(host, [], "skills")
  check(ids.length === 0, `skills are still listed: ${ids.join(", ")}`)
  const commands = await skillCommands(host, "commands")
  check(commands.length === 0, `skill commands are still registered: ${commands.join(", ")}`)
}
