import { createHash } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { ProbedMessage, QaHost, Session } from "../lib/e2e-host.ts"
import { skillPointerBlocks } from "../../src/skill-pointers/pointers.ts"
import type { SkillPointerName } from "../../src/skill-pointers/pointers.ts"
import { bundledSkillPath, readBundledSkill } from "../../src/skills/register.ts"
import { ULTRAWORK_DIRECTIVE } from "../../src/ultrawork/directive.ts"
import { children, once, onceTool, taskResults } from "./e113.ts"

// E199~E204는 스킬 포인터(omo `skill-pointers` 컴포넌트, `src/skill-pointers/`)를 실제 opencode serve에서 본다. 판정은 프로브 플러그인이
// 모든 플러그인 훅 뒤에서 본 모델 요청의 메시지이다(머리 80자, 길이, sha256).

export const E204_OPTIONS = { skill_pointers: false }
export const E205_OPTIONS = { disabled_skills: ["ulw-plan"] }

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")
const isPointer = (message: ProbedMessage) => /^<omo-(?:mass-ulw|ulw-plan|ulw-loop)-(?:pointer|mode)>/.test(message.head)
const isDirective = (message: ProbedMessage | undefined) =>
  message?.role === "user" && message.length === ULTRAWORK_DIRECTIVE.length && message.head === ULTRAWORK_DIRECTIVE.slice(0, 80)

/** 세션의 마지막 요청과 그 안에서 `text`로 시작하는 가장 늦은 사용자 메시지의 위치이다. */
async function lastRequest(host: QaHost, session: Pick<Session, "sessionID">, text: string, label: string) {
  const requests = await host.contexts(session, label)
  const last = requests.at(-1)
  check(last !== undefined, `no request was probed for ${label}`)
  const index = last.messages.findLastIndex((message) => message.role === "user" && message.head === text.slice(0, 80))
  check(index !== -1, `the probed request for ${label} has no user message "${text}"`)
  return { messages: last.messages, index }
}

// 키워드가 먼저 오는 서술이다. 그래서 바인딩하지 않고 조건부 포인터를 받는다. `ulw`도 독립 단어이므로 ultrawork도 무장한다.
async function pointerScenario(host: QaHost, skill: SkillPointerName, text: string) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const [expected] = skillPointerBlocks(text, { sessionID: session.sessionID, loaded: () => false, hiddenPath: () => undefined })
  check(expected?.includes(`load the built-in \`${skill}\` skill with the skill tool`) === true, "the local pointer does not name the skill tool")
  check(expected !== undefined && expected.startsWith(`<omo-${skill}-pointer>`), `the local table gives no ${skill} pointer for the prompt`)

  // when
  await host.prompt(session, text)

  // then: 사용자 메시지 바로 앞에 원문과 같은 포인터가 하나 있고, 그 앞에 ultrawork 지시문이 있다(omo 컴포넌트 순서)
  const { messages, index } = await lastRequest(host, session, text, "request")
  const pointer = messages[index - 1]
  host.observations.pointer = pointer
  check(pointer?.role === "user" && pointer.sha256 === sha256(expected), `the ${skill} prompt was not preceded by the exact ${skill} pointer`)
  check(messages.filter(isPointer).length === 1, "the request carries more than one skill pointer")
  check(isDirective(messages[index - 2]), "the ultrawork directive does not come right before the pointer")
}

export const e199 = (host: QaHost) => pointerScenario(host, "mass-ulw", "mass ulw harness check: reply OK and call no tools.")
export const e200 = (host: QaHost) => pointerScenario(host, "ulw-plan", "ulw plan harness check: reply OK and call no tools.")
export const e201 = (host: QaHost) => pointerScenario(host, "ulw-loop", "ulw loop harness check: reply OK and call no tools.")

// E202: 이름이 없는 프롬프트, 인라인 코드 안의 이름, 더 긴 식별자의 조각인 이름은 포인터를 받지 않는다.
export async function e202(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const prompts = [
    "Harness check one: reply OK and call no tools.",
    "Harness check two: what does `ulw-loop` mean? Answer in one sentence and call no tools.",
    "Harness check three: the mass-ulw-refactor lane finished. Reply OK and call no tools.",
  ]

  for (const [index, text] of prompts.entries()) {
    // when
    await host.prompt(session, text)

    // then
    const { messages } = await lastRequest(host, session, text, `request:${index}`)
    check(!messages.some(isPointer), `prompt ${index + 1} got a skill pointer`)
  }
}

// E203: 서브에이전트의 프롬프트는 부모가 쓴 텍스트이다. 그래서 그 안의 스킬 이름은 자식 세션에 포인터를 넣지 않는다. 부모 프롬프트의 이름은
// JSON 인자의 큰따옴표 안이어서 부모도 받지 않는다.
export async function e203(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const childPrompt = "ulw-loop check: list the file names in the current directory, then end your turn."

  // when
  await host.prompt(session, once({ subagent_type: "explore", task_summary: "skill pointer child check", prompt: childPrompt }))

  // then
  const [result] = await taskResults(host, session, "parent")
  const [child] = await children(host, session.sessionID)
  check(result?.status === "completed" && child?.agent === "explore", "the parent did not complete an explore task")
  const requests = await host.contexts({ sessionID: child.id }, "childRequests")
  const messages = requests.flatMap((request) => request.messages)
  check(messages.some((message) => message.role === "user" && message.head.startsWith("ulw-loop check")),
    "the child session never received the ulw-loop prompt, so the check proves nothing")
  check(!messages.some(isPointer), "the child session got a skill pointer")
  const parent = await host.contexts(session, "parentRequests")
  check(!parent.flatMap((request) => request.messages).some(isPointer), "the parent got a skill pointer although the name was quoted")
}

/** 서버가 실은 플러그인의 번들 SKILL.md 경로이다(`e194.ts`의 `bundledSkillDir`와 같은 규칙). */
function serverSkillPath(host: QaHost, id: string) {
  const target = host.env.pluginTarget
  return isAbsolute(target) ? join(target, "skills", id, "SKILL.md") : bundledSkillPath(id)
}

const PLAN_PROMPT = "ulw plan harness check: reply OK and call no tools."
// 번들 ulw-plan 본문의 첫 줄이다. skill 도구 결과에 이 줄이 있으면 번들 스킬을 불러온 것이다.
const bundledPlanLine = () => readBundledSkill("ulw-plan").content.trim().split("\n")[0]!

/** ulw-plan 프롬프트의 포인터가 번들 경로를 read 도구로 읽게 하는지 본다. */
async function pathPointer(host: QaHost, session: Session) {
  const path = serverSkillPath(host, "ulw-plan")
  const [expected] = skillPointerBlocks(PLAN_PROMPT, { sessionID: session.sessionID, loaded: () => false, hiddenPath: () => path })
  check(expected?.includes(`read ${path} with the read tool`) === true, "the local pointer does not name the read tool and the path")
  await host.prompt(session, PLAN_PROMPT)
  const { messages, index } = await lastRequest(host, session, PLAN_PROMPT, "request")
  host.observations.pointer = messages[index - 1]
  check(messages[index - 1]?.sha256 === sha256(expected!), "the ulw-plan prompt was not preceded by the exact path pointer")
  return path
}

// E205: `disabled_skills`로 숨긴 ulw-plan의 포인터는 번들 SKILL.md 경로를 read 도구로 읽게 한다. 그 전제도 본다: skill 도구는
// 숨긴 스킬을 이름으로도, SKILL.md 경로로도 불러오지 못한다.
export async function e205(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")

  // when / then: 포인터
  const path = await pathPointer(host, session)

  // when / then: skill 도구
  await host.prompt(session, onceTool("skill", { id: "ulw-plan" }))
  await host.prompt(session, onceTool("skill", { id: path }))
  const results = await taskResults(host, session, "skillCalls", "skill")
  host.observations.skillResults = results.map((result) => ({ ...result, text: result.text.slice(0, 2000) }))
  check(results.length >= 2, "the model did not call the skill tool twice")
  check(!results.some((result) => result.text.includes(bundledPlanLine())), "the skill tool loaded the hidden bundled ulw-plan")
}

// E206: 프로젝트의 같은 이름 스킬(`.opencode/skills/ulw-plan`)이 번들 ulw-plan을 가리면 포인터는 번들 경로를 read 도구로 읽게 한다.
// 그 전제도 본다: skill 도구의 `ulw-plan`은 프로젝트 스킬을 불러온다.
export async function e206(host: QaHost) {
  // given
  const skill = join(host.env.work, ".opencode", "skills", "ulw-plan")
  await mkdir(skill, { recursive: true })
  await writeFile(join(skill, "SKILL.md"), "---\nname: ulw-plan\ndescription: e206 project skill\n---\nE206 PROJECT ULW-PLAN BODY\n")
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const { data } = await host.client.skill.list({ location: { directory: host.env.work } }, host.options)
  host.observations.listed = data.filter((info) => info.id === "ulw-plan").map((info) => info.path)

  // when / then: 포인터
  await pathPointer(host, session)

  // when / then: skill 도구
  await host.prompt(session, onceTool("skill", { id: "ulw-plan" }))
  const results = await taskResults(host, session, "skillCalls", "skill")
  host.observations.skillResults = results.map((result) => ({ ...result, text: result.text.slice(0, 2000) }))
  check(results.some((result) => result.text.includes("E206 PROJECT ULW-PLAN BODY")), "the skill tool did not load the project ulw-plan")
  check(!results.some((result) => result.text.includes(bundledPlanLine())), "the skill tool loaded the shadowed bundled ulw-plan")
}

// E204: `skill_pointers: false`이면 포인터를 넣지 않는다. ultrawork 지시문은 그대로 들어간다.
export async function e204(host: QaHost) {
  // given
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const text = "ulw loop harness check: reply OK and call no tools."

  // when
  await host.prompt(session, text)

  // then
  const { messages, index } = await lastRequest(host, session, text, "request")
  check(!messages.some(isPointer), "the prompt got a skill pointer with skill_pointers: false")
  check(isDirective(messages[index - 1]), "the ultrawork directive is missing, so the option turned off more than the pointers")
}
