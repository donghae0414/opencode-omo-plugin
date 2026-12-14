import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { memoryCommand } from "./e37.ts"

// E38은 모델 turn을 보내는 /memory-init과 /remember를 실제 서버에서 확인한다. repo가 없는 identity에서 시작한다.
// 1. /memory-init은 repo를 만들고 [MEMORY INITIALIZATION] 사용자 turn을 보낸다. 모델은 그 turn에서 memory 도구로 초기 memory를 쓴다.
// 2. repo가 있으면 /memory-init은 senpi 문구로 거부한다.
// 3. /remember는 [MEMORY REQUEST] 사용자 turn을 보낸다. 모델은 그 turn에서 memory 도구로 그 내용을 저장한다.
// 4. 명령이 보낸 turn은 사용자 입력이 아니므로 Omo-Turn 트레일러의 user turn 수에 세지 않는다(senpi는 extension 입력을 세지 않음).

const FACT = "The QA release checklist lives in docs/qa-release.md."

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  check(result.status === 0, `git ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout
}

export async function e38(host: QaHost) {
  // given: repo가 없는 identity
  const identity = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  const repo = identity.paths.repo
  const session = await host.createSession()
  await host.plugin()

  // when: /memory-init
  const init = await memoryCommand(host, session, "memory-init", "", "memoryInit")
  await host.idle(session)
  const initTranscript = await host.transcript(session, "afterInit")

  // then: repo가 생기고, 초기화 turn이 사용자 메시지로 들어가 모델이 memory 도구로 썼다
  check(init.message === `initialized memory repository at ${repo}; initialization turn sent`, "/memory-init did not initialize the repository")
  const initTurn = initTranscript.find((message) => message.type === "user" && message.text.startsWith("[MEMORY INITIALIZATION]\nThe user invoked /memory-init."))
  check(initTurn !== undefined, "the initialization turn is not in the session")
  const initLog = git(repo, "log", "--format=%B%x00")
  host.observations.initLog = initLog
  check(initLog.includes("Omo-Writer: memory-tool") && initLog.includes(`Omo-Session: ${session.sessionID}`), "the model wrote no memory in the initialization turn")
  check(initLog.includes("Omo-Turn: 0"), "the command turn was counted as a user turn")

  // when / then: repo가 있으면 거부한다
  const again = await memoryCommand(host, session, "memory-init", "", "memoryInitAgain")
  check(/^memory already initialized for .+ \(HEAD [0-9a-f]{8}\); use \/memory to view or \/doctor to audit$/.test(again.error ?? ""), "/memory-init did not refuse an initialized repository")

  // when: /remember
  const remember = await memoryCommand(host, session, "remember", FACT, "remember")
  await host.idle(session)
  const transcript = await host.transcript(session, "afterRemember")

  // then: 요청 turn이 들어가고 모델이 그 내용을 memory에 저장했다
  check(remember.message === `memory request sent for ${identity.id}`, "/remember did not send the memory request")
  check(transcript.some((message) => message.type === "user" && message.text.startsWith("[MEMORY REQUEST] Persist this as long-term memory") && message.text.endsWith(FACT)),
    "the memory request turn is not in the session")
  const saved = git(repo, "grep", "-l", "qa-release.md", "HEAD").trim()
  host.observations.rememberedIn = saved
  check(saved.length > 0, "the remembered fact is not in the memory repository")
}
