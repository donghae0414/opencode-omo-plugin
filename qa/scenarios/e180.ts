import { BUNDLED_SKILLS, readBundledSkill } from "../../src/skills/register.ts"
import { check, tools } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { children, firstUserText, once, onceTool, taskResults } from "./e113.ts"

// E180~E185는 git 스킬과 `git_master` 옵션(omo `omo-senpi/src/components/git-master/`)을 실제 opencode serve에서 본다. 판정은 서버의 스킬
// 목록, `skill` 도구 결과, 모델이 부른 `shell` 명령, QA 저장소의 커밋, 자식 세션의 첫 프롬프트이다.

export const E184_OPTIONS = { git_master: { git_env_prefix: "", include_co_authored_by: true } }
export const E185_OPTIONS = { disabled_skills: ["git-master"] }

const PREFIX_BLOCK = "<git_env_prefix>\nRun git with `GIT_MASTER=1` in its environment for the user's git hooks: `GIT_MASTER=1 git` on a `shell` line.\n</git_env_prefix>"
const ATTRIBUTION = "<commit_attribution>"
const CO_AUTHOR = "Co-authored-by: sisyphus-dev-ai <sisyphus-dev-ai@users.noreply.github.com>"
const GIT_BODY = readBundledSkill("git").content.trim().slice(0, 300)

async function skillIDs(host: QaHost, label: string) {
  const { data } = await host.client.skill.list({ location: { directory: host.env.work } }, host.options)
  const ids = data.map((skill) => String(skill.id)).sort()
  host.observations[label] = ids
  return ids
}

/** 모델이 `skill` 도구로 `id`를 불러오게 하고 끝난 결과의 본문을 돌려준다. */
async function loadSkill(host: QaHost, session: Session, id: string, label: string) {
  await host.prompt(session, onceTool("skill", { id }))
  const calls = tools(await host.transcript(session, label), "skill").filter((part) => part.state.status === "completed")
  host.observations[`${label}:inputs`] = calls.map((part) => part.state.input)
  const results = (await taskResults(host, session, `${label}:results`, "skill")).filter((item) => item.status === "completed")
  check(results.length === 1, `the session has ${results.length} completed skill results for ${id}`)
  const result = results[0]!
  host.observations[label] = result.text.slice(0, 4000)
  return result.text
}

/** `load_skills: ["git"]`인 `task` 자식의 첫 프롬프트이다. */
async function childPrompt(host: QaHost, session: Session, marker: string) {
  await host.prompt(session, once({
    category: "quick", prompt: `Reply with the single word ${marker}.`, load_skills: ["git"], run_in_background: false, task_summary: marker.toLowerCase(),
  }))
  const kids = await children(host, session.sessionID)
  const prompts = await Promise.all(kids.map(async (child, index) => firstUserText(await host.transcript({ sessionID: child.id }, `child:${index}`)) ?? ""))
  host.observations.childPrompts = prompts.map((prompt) => prompt.slice(0, 3000))
  const prompt = prompts.find((text) => text.includes(GIT_BODY))
  check(prompt !== undefined, "no child's first prompt carries the git skill body")
  return prompt
}

// E180: git 스킬이 다른 번들 스킬과 같이 스킬 목록에 있다.
export async function e180(host: QaHost) {
  await host.createSession()
  await host.plugin()
  const ids = await skillIDs(host, "skills")
  const missing = BUNDLED_SKILLS.filter((id) => !ids.includes(id))
  check(missing.length === 0, `bundled skills are missing: ${missing.join(", ")}`)
  check(ids.includes("git"), "git is not listed")
}

// E181: 기본 설정에서 `skill` 도구로 git을 불러오면 결과에 git 본문과 GIT_MASTER=1 접두어 블록이 있고 attribution 지시문은 없다. 옛 이름
// `git-master`로 불러와도 git 스킬이 같은 모양으로 온다. 플러그인은 `execute.before`에서 입력을 `git`으로 바꾸므로 세션 기록에는 `git`이
// 남는다. 그래서 플러그인보다 먼저 로드한 프로브가 모델이 보낸 입력(`git-master`)을 본다. 이름마다 세션을 따로 둔다.
export async function e181(host: QaHost) {
  for (const id of ["git", "git-master"]) {
    const session = await host.createSession()
    if (id === "git") {
      await host.plugin()
      await host.plugin(host.env.work, "qa-tool-probe")
    }
    const text = await loadSkill(host, session, id, `load:${id}`)
    const sent = (await host.toolEvents(session, `toolEvents:${id}`)).filter((event) => event.hook === "before" && event.tool === "skill")
      .map((event) => (event.input as { readonly id?: unknown } | undefined)?.id)
    check(sent.length === 1 && sent[0] === id, `the model did not call the skill tool once with ${id}: ${JSON.stringify(sent)}`)
    check(text.includes(GIT_BODY), `the ${id} result does not carry the git skill body`)
    check(text.includes(`# Skill: git\n\n${PREFIX_BLOCK}\n\n# Git`), `the ${id} result has no GIT_MASTER=1 block before the body`)
    check(!text.includes(ATTRIBUTION) && !text.includes(CO_AUTHOR), `the ${id} result has a commit attribution directive`)
  }
}

// E182: 모델이 git 스킬을 불러온 뒤 QA 저장소에서 파일 하나를 커밋한다. 커밋한 `shell` 명령은 `GIT_MASTER=1 git`으로 시작하고 커밋 메시지에
// Co-authored-by trailer가 없다.
export async function e182(host: QaHost) {
  const work = host.env.work
  await Bun.$`git -C ${work} config user.name qa`.quiet()
  await Bun.$`git -C ${work} config user.email qa@example.invalid`.quiet()
  await Bun.$`git -C ${work} commit -q --allow-empty -m init`.quiet()
  const session = await host.createSession()
  await host.plugin()
  await host.prompt(session, "Load the git skill with the skill tool and follow it. Then create the file e182.txt in the repository root " +
    "with the single line e182, and commit only that file with the message \"add e182\". Do not push. Nobody will answer questions: do not " +
    "call the question tool. End your turn after the commit.")
  const messages = await host.transcript(session, "transcript")
  const loaded = tools(messages, "skill").some((part) => part.state.status === "completed" && part.state.input.id === "git")
  check(loaded, "the model did not load the git skill with the skill tool")
  const commands = tools(messages, "shell").map((part) => String((part.state.input as { readonly command?: unknown }).command ?? ""))
  host.observations.shellCommands = commands
  const commits = commands.filter((command) => /\bgit\b(?:\s+-C\s+\S+)?(?:\s+-c\s+\S+)*\s+commit\b/.test(command))
  check(commits.length >= 1, "the model ran no git commit command")
  check(commits.every((command) => /(?:^|[;&|(]\s*|\n)GIT_MASTER=1 git\b/.test(command) || command.trimStart().startsWith("GIT_MASTER=1 git")),
    `a git commit command has no GIT_MASTER=1 prefix: ${commits.join(" | ")}`)
  const log = (await Bun.$`git -C ${work} log -1 --format=%B%n--%n%H -- e182.txt`.quiet().text()).trim()
  host.observations.lastCommit = log
  check(log.startsWith("add e182"), `the last commit of e182.txt is not "add e182": ${log}`)
  check(!/co-authored-by/i.test(log), "the commit message has a Co-authored-by trailer")
}

// E183: `task`의 `load_skills: ["git"]`가 자식의 첫 프롬프트에 git 본문과 GIT_MASTER=1 접두어 블록을 싣는다. 기본 설정이므로 attribution
// 지시문은 없다.
export async function e183(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const prompt = await childPrompt(host, session, "E183-CHILD-OK")
  check(prompt.includes(`${PREFIX_BLOCK}\n\n# Git`), "the child's git skill has no GIT_MASTER=1 block before the body")
  check(!prompt.includes(ATTRIBUTION), "the child's git skill has a commit attribution directive")
}

// E184: `git_env_prefix: ""`와 `include_co_authored_by: true`이면 omo처럼 접두어 블록이 없고 co-author 지시문이 붙는다. 예시 명령에는 접두어가
// 없다. `skill` 도구와 `load_skills` 둘 다 같다.
export async function e184(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const directive = `${ATTRIBUTION}\nEvery commit you create carries \`${CO_AUTHOR}\` exactly once: \`git -c trailer.ifexists=addIfDifferent commit -m "{Commit Message}" --trailer "${CO_AUTHOR}"\`. After a squash, amend once with a fresh \`-m\` so one copy remains.\n</commit_attribution>`
  const text = await loadSkill(host, session, "git", "load:git")
  check(text.includes(GIT_BODY), "the skill result does not carry the git skill body")
  check(!text.includes("<git_env_prefix>"), "the skill result still has a git_env_prefix block")
  check(text.includes(directive), "the skill result has no co-author directive with an unprefixed example")
  const prompt = await childPrompt(host, await host.createSession(), "E184-CHILD-OK")
  check(!prompt.includes("<git_env_prefix>"), "the child's git skill still has a git_env_prefix block")
  check(prompt.includes(directive), "the child's git skill has no co-author directive")
}

// E185: `disabled_skills: ["git-master"]`는 omo 별칭 표처럼 git을 숨긴다. 다른 번들 스킬은 있다.
export async function e185(host: QaHost) {
  await host.createSession()
  await host.plugin()
  const ids = await skillIDs(host, "skills")
  check(!ids.includes("git") && !ids.includes("git-master"), "git is still listed")
  const missing = BUNDLED_SKILLS.filter((id) => id !== "git" && !ids.includes(id))
  check(missing.length === 0, `other bundled skills are missing: ${missing.join(", ")}`)
}
