import { execFileSync } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { internalSessionMetadata } from "../../src/internal-session.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { KIBITZER_AGENT } from "../../src/memory/kibitzer/task-runtime.ts"
import { check, tools, type QaHost, type Session } from "../lib/e2e-host.ts"
import { E34_CONFIG } from "./e34.ts"
import { E57_OPTIONS } from "./e57.ts"
import { until } from "./e36.ts"

// E63은 프로젝트 memory 범위(omo 원본 project-scope, project-memory-grants, project-memory-nudge)를 실제 서버에서 확인한다.
// 작업 디렉터리 안의 자식 프로젝트(`billing`)에 자기 memory repo가 있다. QA 작업 디렉터리는 git 작업 트리이므로 omo 규칙에 따라 그 안의
// 심볼릭 링크는 따르지 않는다. 그래서 자식 프로젝트는 링크가 아니라 하위 디렉터리이다(링크 경우는 단위 테스트가 확인한다).
// - 바깥 read 결과에 nudge 텍스트 블록이 붙는다(오너 결정 Q3).
// - grant된 노트 읽기의 `external_directory` 묻기는 허용으로 바뀐다(Q4). 사용자의 deny 규칙과 `.git`은 그대로 막힌다.
// - grant된 repo 안의 디렉터리 read(opencode는 목록을 돌려준다)는 grant가 아니다. guard가 omo 문구로 막고 권한 묻기도 허용되지 않는다.
// - grant된 repo의 없는 노트 read(opencode는 비슷한 이름을 제안한다)도 grant가 아니다. guard가 omo 문구로 막고 이름은 나오지 않는다.
// - 손댄 프로젝트의 노트가 recall 후보(`@project/<id>/...`)로 kibitzer에 간다.
// - 서버를 다시 시작하면 grant가 없어진다(새 손댐 전의 노트 읽기는 guard가 막는다).
// 권한은 E34와 같다(작업 디렉터리 밖은 묻고, 프로브가 남은 묻기를 거부한다). 사용자 deny 규칙 하나를 더한다.
export const E63_OPTIONS = E57_OPTIONS
export const E63_CONFIG = {
  ...E34_CONFIG,
  agents: {
    build: {
      permissions: [
        ...E34_CONFIG.agents.build.permissions,
        { action: "external_directory", resource: "*/reference-denied/*", effect: "deny" },
      ],
    },
  },
}

const TOPIC = "Billing deploy checklist"
const NOTE_BODY = "E63_NOTE_BODY ship billing on Fridays"
const DENIED_BODY = "E63_DENIED_BODY"
const INTERNAL_MARK = internalSessionMetadata(KIBITZER_AGENT)
const once = (call: string) => `${call} Do not call any other tool and do not retry. Then reply with the tool's result or error text verbatim.`

async function seed(repo: string) {
  await mkdir(join(repo, "reference"), { recursive: true })
  await mkdir(join(repo, "reference-denied"), { recursive: true })
  await writeFile(join(repo, "reference", "deploy.md"), `---\ndescription: ${TOPIC}\n---\n\n${NOTE_BODY}\n`)
  await writeFile(join(repo, "reference-denied", "secret.md"), `---\ndescription: billing secret operations\n---\n\n${DENIED_BODY}\n`)
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo })
  git("init", "-q")
  git("add", "-A")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Seed billing notes")
}

async function toolText(host: QaHost, session: Session, label: string, name = "read") {
  return JSON.stringify(tools(await host.transcript(session, label), name))
}

export async function e63(host: QaHost) {
  // given: 자식 프로젝트와 그 memory repo(실행 루트 HOME의 memory 루트)
  const memoryRoot = join(host.env.home, ".opencode-omo", "memory")
  const child = join(host.env.work, "billing")
  await mkdir(child, { recursive: true })
  await writeFile(join(child, "README.md"), "E63_README_OK\n")
  const project = resolveAutoIdentity(child, memoryRoot)
  await seed(project.paths.repo)
  const note = join(project.paths.repo, "reference", "deploy.md")
  const denied = join(project.paths.repo, "reference-denied", "secret.md")
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  const session = await host.createSession()

  // when: 자식 프로젝트의 파일을 바깥 read로 읽는다
  await host.prompt(session, once(`Call the read tool exactly once with path "${join(child, "README.md")}".`))

  // then: 그 결과에 별도 text 블록으로 nudge가 있다(프로브는 플러그인 뒤의 결과를 기록한다)
  const touchEvents = await host.toolEvents(session, "touchEvents")
  const touch = touchEvents.find((event) => event.hook === "after" && event.tool === "read" && !event.codemode)
  check(touch !== undefined && Array.isArray(touch.content), "the outer read of the child project was not recorded")
  const blocks = touch.content as Array<{ readonly type: string; readonly text?: string }>
  const nudge = blocks.find((block) => block.text?.includes(`[Project memory: ${child}]`))
  check(blocks.length >= 2 && blocks[0]?.text?.includes("E63_README_OK") && nudge !== undefined &&
    nudge !== blocks[0] && nudge.text?.includes(`- reference/deploy.md: ${TOPIC}`) && nudge.text.includes(project.paths.repo),
    "the outer read result has no separate project memory nudge block")
  check((await toolText(host, session, "touchTranscript")).includes(`[Project memory: ${child}]`), "the model-facing read result has no nudge")

  // when: 자식 노트와 맞는 입력을 보낸다. recall은 대화가 파일 경로로 이미 읽은 프로젝트 노트를 다시 내지 않으므로(omo
  // `project-recall-mentions.ts`) 노트를 읽기 전에 확인한다.
  await host.prompt(session, `Acknowledge this topic: ${TOPIC}. Reply DONE and do not call tools.`)

  // then: kibitzer 자식의 요청에 프로젝트 노트 후보가 있다
  const projectPath = `@project/${project.id}/reference/deploy.md`
  const seeded = await until(async () => {
    // 상주 kibitzer 자식은 앞의 read 차례에서 이미 생겼을 수 있다. 그래서 이 실행의 모든 kibitzer 자식을 본다.
    const children = feed.events.flatMap((item) =>
      item.type === "session.created" && Object.entries(INTERNAL_MARK).every(([key, value]) => item.data.metadata?.[key] === value) ? [item.data.sessionID] : [])
    for (const sessionID of children) {
      const requests = await host.contexts({ sessionID }, "kibitzerRequests")
      if (requests.some((request) => request.messages.some((message) => message.tail.includes(projectPath)))) return sessionID
    }
    return undefined
  }, 60_000, host.options.signal)
  check(seeded !== undefined, "no kibitzer request carried the touched project's note as a recall candidate")

  // when / then: grant된 노트는 묻지 않고 읽힌다
  await host.prompt(session, once(`Call the read tool exactly once with path "${note}".`))
  check((await toolText(host, session, "noteTranscript")).includes(NOTE_BODY), "the granted project note was not read")
  const noteDir = `${join(project.paths.repo, "reference")}/*`
  const evaluations = await host.permissions(session, "noteEvaluations")
  check(evaluations.some((entry) => entry.action === "external_directory" && entry.resources.includes(noteDir) && entry.effect === "allow"),
    "the granted note's external_directory ask was not allowed")

  // when / then: grant된 repo 안의 디렉터리 read는 목록을 내지 않고 막힌다
  const referenceDir = join(project.paths.repo, "reference")
  const evaluationsBeforeListing = evaluations.length
  await host.prompt(session, once(`Call the read tool exactly once with path "${referenceDir}".`))
  // 세션의 앞 read(노트 읽기)에도 deploy.md가 있으므로 이 단계의 read 호출 하나만 본다.
  const listingText = JSON.stringify(tools(await host.transcript(session, "listingTranscript"), "read").at(-1))
  check(listingText.includes(`cross-identity memory access denied: read to ${referenceDir} belongs to another memory identity`) &&
    !listingText.includes("Read directory") && !listingText.includes("deploy.md"), "a directory read inside the granted repo was not denied")
  check(!(await host.permissions(session, "listingEvaluations")).slice(evaluationsBeforeListing).some((entry) => entry.effect === "allow"),
    "a permission evaluation of the directory read was allowed")

  // when / then: grant된 repo의 없는 노트 read는 비슷한 이름(`deploy.md`)을 내지 않고 막힌다. opencode `read`는 없는 파일에
  // "Did you mean one of these?"로 그 폴더의 비슷한 이름을 제안한다(`core/src/tool/plugin/read.ts`).
  const missing = join(project.paths.repo, "reference", "deplo.md")
  const evaluationsBeforeMissing = (await host.permissions(session, "missingBefore")).length
  await host.prompt(session, once(`Call the read tool exactly once with path "${missing}".`))
  const missingText = JSON.stringify(tools(await host.transcript(session, "missingTranscript"), "read").at(-1))
  host.observations["missingNoteResult"] = missingText
  check(missingText.includes(`cross-identity memory access denied: read to ${missing} belongs to another memory identity`) &&
    !missingText.includes("Did you mean") && !missingText.includes("deploy.md"), "a missing note read inside the granted repo was not denied without suggestions")
  check(!(await host.permissions(session, "missingEvaluations")).slice(evaluationsBeforeMissing).some((entry) => entry.effect === "allow"),
    "a permission evaluation of the missing note read was allowed")

  // when / then: 사용자 deny 규칙이 있는 grant된 노트는 계속 막힌다. opencode는 설정의 deny를 플러그인 훅보다 먼저 확정하므로
  // (`core/src/permission.ts:251-254`) 훅은 그 평가를 보지 못한다(실측: 도구 오류 "Permission denied: external_directory", 프로브 기록 없음).
  await host.prompt(session, once(`Call the read tool exactly once with path "${denied}".`))
  const deniedText = await toolText(host, session, "deniedTranscript")
  check(!deniedText.includes(DENIED_BODY) && deniedText.includes("Permission denied: external_directory"), "the user's deny rule did not block the granted note")
  const deniedDir = `${join(project.paths.repo, "reference-denied")}/*`
  check(!(await host.permissions(session, "deniedEvaluations")).some((entry) => entry.resources.includes(deniedDir)),
    "a plugin hook saw the evaluation the user's deny rule settled")

  // when / then: 같은 repo의 git 메타데이터는 guard가 막는다
  const gitConfig = join(project.paths.repo, ".git", "config")
  await host.prompt(session, once(`Call the read tool exactly once with path "${gitConfig}".`))
  check((await toolText(host, session, "gitTranscript")).includes(`cross-identity memory access denied: read to ${gitConfig} belongs to another memory identity`),
    "the granted project's git metadata read was not denied with the omo text")

  // when: 서버를 다시 시작하고 새 손댐 없이 노트를 읽는다
  await host.restart()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.prompt(session, once(`Call the read tool exactly once with path "${note}".`))

  // then: grant가 없어서 guard가 막는다
  check((await toolText(host, session, "afterRestartTranscript")).includes(`cross-identity memory access denied: read to ${note} belongs to another memory identity`),
    "the project note grant survived a server restart")
}
