import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { ProbedRequest, QaHost } from "../lib/e2e-host.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"

// QA 서버의 HOME은 실행 루트 아래이다(qa-env). memory 루트는 그 HOME의 `.opencode-omo/memory`이다.
// build 에이전트 규칙은 모두 허용하고 작업 디렉터리 밖 접근(`external_directory`)만 묻는다. 자기 memory repo 읽기는 플러그인이 허용한다.
// 프로브는 플러그인 훅 뒤의 결과를 기록하고, 남은 묻기는 거부한다.
export const E34_CONFIG = {
  permission: {},
  agents: { build: { permissions: [{ action: "*", resource: "*", effect: "allow" }, { action: "external_directory", resource: "*", effect: "ask" }] } },
}

const CREATE =
  'Call the memory tool exactly once with these arguments: command "create", file_path "system/qa-build.md", ' +
  'description "QA build command", file_text "The build command is bun run build.", reason "remember the build command", ' +
  'source "agent". Then reply DONE.'
const STR_REPLACE =
  'Call the memory tool exactly once with these arguments: command "str_replace", file_path "system/qa-build.md", ' +
  'old_string "bun run build", new_string "bun run build:all", reason "update the build command", source "agent". ' +
  "Do not read the file again first and do not retry. Then reply with the tool's result or error text verbatim."
const DOWNGRADE =
  'Call the memory tool exactly once with these arguments: command "create", file_path "system/qa-pref.md", ' +
  'description "QA preference", file_text "Prefers tabs.", reason "remember the preference", source "user", ' +
  'user_quote "I prefer tabs". Then reply DONE.'

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  check(result.status === 0, `git ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout
}

const memoryPart = (request: ProbedRequest | undefined, id: string) =>
  request?.system.find((part) => part.head.startsWith(`<!-- opencode-omo-memory:${id}:begin -->`))

/** 세션 기록의 도구 호출 부분 전체이다. Code Mode에서는 memory 호출 결과가 `execute` 결과 안에 있다. */
async function toolText(host: QaHost, session: { readonly sessionID: string }, label: string) {
  const messages = await host.transcript(session, label)
  return JSON.stringify(messages.flatMap((message) => (message.type === "assistant" ? message.content.filter((part) => part.type === "tool") : [])))
}

export async function e34(host: QaHost) {
  // given
  const home = host.env.home
  const memoryRoot = join(home, ".opencode-omo", "memory")
  const identity = resolveAutoIdentity(host.env.work, memoryRoot)
  const repo = identity.paths.repo
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when / then: 첫 쓰기가 repo를 senpi 시드, hook, 로컬 설정과 함께 만든다
  await host.prompt(session, CREATE)
  check((await toolText(host, session, "create")).includes("committed locally"), "the memory create call did not commit")
  check(existsSync(join(repo, ".git")), `no memory repo at ${repo}`)
  const config = git(repo, "config", "--local", "--list").split("\n")
  host.observations.gitConfig = config
  for (const line of [`omo.agentid=${identity.id}`, `user.email=${identity.id}@omo.local`, "user.name=OmO Agent", "commit.gpgsign=false", "gc.auto=0", "core.autocrlf=false", "omo.owneronly=1"])
    check(config.includes(line), `memory repo config lacks ${line}`)
  const files = git(repo, "ls-files").trim().split("\n")
  host.observations.files = files
  for (const seed of ["system/persona.md", "system/human.md", "system/boundaries.md", "system/self-aware.md", "reference/self/observations.md", "skills/memory-discipline/SKILL.md"])
    check(files.includes(seed), `memory repo lacks seed ${seed}`)
  check(existsSync(join(repo, ".git", "hooks", "pre-commit")) && existsSync(join(repo, ".git", "hooks", "commit-msg")), "memory hooks are missing")
  check(!existsSync(join(repo, ".git", "hooks", "post-commit")), "a post-commit hook was installed")
  const created = git(repo, "log", "-1", "--format=%an <%ae>%n%B")
  host.observations.createCommit = created
  check(created.startsWith(`${identity.id} <${identity.id}@omo.local>\nremember the build command\n\nOmo-Writer: memory-tool\nOmo-Session: ${session.sessionID}\nOmo-Turn: 1\nOmo-Claim-Source: agent`),
    "the create commit lacks the memory tool author or trailers")

  // then: projection은 첫 요청의 system prompt에 있었고(아직 repo가 없음), 같은 세션의 다음 요청에서 바이트가 같다
  const firstRequests = await host.contexts(session, "createRequests")
  const firstPart = memoryPart(firstRequests[0], identity.id)
  check(firstPart !== undefined, "the first request has no memory projection part")
  check(firstPart.tail.includes(`<memory_metadata>\n- AGENT_ID: ${identity.id}\n</memory_metadata>`), "the first request has no memory projection")
  // QA 설정은 Code Mode이다(실측: 요청의 도구에 memory가 없고 execute가 있음). 그래도 도구 섹션은 한 번 들어간다.
  check(firstRequests[0]?.system.filter((part) => part.head.startsWith("## memory\n")).length === 1, "the first request has no single memory tool section")
  // 첫 요청과 쓰기 뒤의 요청이 따로 있어야 비교가 된다. 요청이 하나만 있으면 자기 자신과 비교하게 된다.
  check(firstRequests.length > 1, "the create prompt made a single model request, so the projection after the write cannot be compared")
  const lastPart = memoryPart(firstRequests.at(-1), identity.id)
  check(lastPart?.length === firstPart.length && lastPart.head === firstPart.head && lastPart.tail === firstPart.tail,
    "the projection changed within the session after a write")

  // when / then: 자기 repo 파일 읽기는 opencode 기본 권한(묻기)에서도 막히지 않는다
  const target = join(repo, "system", "qa-build.md")
  await host.prompt(session, `Use the read tool to read the file ${target} and reply with the line that mentions the build command.`)
  const reads = await toolText(host, session, "read")
  check(reads.includes("The build command is bun run build."), "reading the bound memory repo did not complete")
  const outside = join(host.env.root, "outside.md")
  await writeFile(outside, "outside note\n")
  await host.prompt(session, `Use the read tool once to read the file ${outside}. If it fails, reply FAILED and do not retry.`)
  const evaluations = await host.permissions(session, "permissions")
  const repoDirectory = evaluations.find((entry) => entry.action === "external_directory" && entry.resources.every((resource) => resource.startsWith(repo)))
  const outsideDirectory = evaluations.find((entry) => entry.action === "external_directory" && entry.resources.some((resource) => resource.startsWith(host.env.root + "/*")))
  check(repoDirectory?.effect === "allow", "the external_directory check for the memory repo was not allowed")
  check(outsideDirectory?.effect === "ask", "the external_directory check for a file outside the memory repo was not left to the rules (ask)")

  // when / then: 읽은 뒤 바깥에서 바뀐 블록에 쓰면 stale-read로 거부된다
  await writeFile(target, (await readFile(target, "utf8")).replace("bun run build.", "make build."))
  git(repo, "-c", "core.hooksPath=", "commit", "-q", "--no-verify", "-am", "outside edit")
  await host.prompt(session, STR_REPLACE)
  const stale = await toolText(host, session, "staleRead")
  check(stale.includes("changed since your read"), "the str_replace after an outside edit was not refused as stale")

  // when / then: 승인이 아닌 user_quote는 agent로 낮아지고, turn 수는 사용자 메시지 수이다
  await host.prompt(session, DOWNGRADE)
  // facts 추출기가 settle 뒤에 따로 커밋할 수 있다(실측: HEAD가 `chore(facts): extract 1 fact`). 이 호출의 커밋을 reason으로 찾는다.
  const downgraded = git(repo, "log", "-1", "--format=%B", "--grep=^remember the preference$")
  host.observations.downgradeCommit = downgraded
  // 이 세션의 다섯 번째 사용자 프롬프트이다(create, 자기 repo 읽기, 밖 파일 읽기, str_replace, 이 프롬프트).
  check(downgraded.includes("Omo-Turn: 5") && downgraded.includes("Omo-Claim-Source: agent") && downgraded.includes("Omo-Claim-Downgraded: unverified-user-quote"),
    "the unverified user quote was not downgraded, or Omo-Turn is not the user turn count")

  // when / then: 새 세션의 projection은 지금 HEAD의 system 파일을 보인다
  const fresh = await host.createSession()
  await host.prompt(fresh, "Reply OK and call no tools.")
  const freshPart = memoryPart((await host.contexts(fresh, "freshRequests"))[0], identity.id)
  check(freshPart?.tail.includes("Prefers tabs."), "a new session's projection does not show the committed system file")

  // when / then: 다른 프로젝트 디렉터리의 세션은 다른 identity이다
  const other = join(host.env.root, "projects", "other")
  await mkdir(other, { recursive: true })
  const otherSession = await host.createSession(other)
  await host.plugin(other)
  await host.plugin(other, "qa-tool-probe")
  await host.prompt(otherSession, "Reply OK and call no tools.")
  const otherId = resolveAutoIdentity(other, memoryRoot).id
  check(otherId !== identity.id && memoryPart((await host.contexts(otherSession, "otherRequests", other))[0], otherId) !== undefined,
    "a session in another directory did not get its own identity")

  // when / then: repo 안의 링크를 지나 repo 밖을 가리키는 경로는 플러그인이 허용하지 않는다(opencode 규칙 ask가 남고 프로브가 거부한다).
  // 다른 확인이 끝난 뒤에 한다. 추적되지 않는 링크가 앞의 쓰기에 영향을 주지 않게 한다.
  const escape = join(host.env.root, "escape")
  await mkdir(escape, { recursive: true })
  await writeFile(join(escape, "escaped.md"), "escaped note outside the repo\n")
  const link = join(repo, "linked")
  await symlink(escape, link)
  const before = (await host.permissions(session, "permissionsBeforeLink")).length
  await host.prompt(session, `Use the read tool once to read the file ${join(link, "escaped.md")}. If it fails, reply FAILED and do not retry.`)
  // E34_CONFIG는 `read`를 허용하고 `external_directory`만 묻는다. 플러그인이 바꿀 수 있는 것은 이 묻기뿐이다.
  const linked = (await host.permissions(session, "permissionsAfterLink")).slice(before).filter((entry) => entry.action === "external_directory")
  await rm(link)
  check(linked.length > 0, "the read through the link made no external_directory check")
  check(linked.every((entry) => entry.effect !== "allow"), "a read through a link out of the memory repo was allowed")
  check(!(await toolText(host, session, "linkedRead")).includes("escaped note outside the repo"), "the read through a link out of the memory repo returned the file")
}
