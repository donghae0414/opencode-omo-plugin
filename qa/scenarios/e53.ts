import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { FactsQueue } from "../../src/memory/core/facts/queue.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { until } from "./e36.ts"

// E53은 facts 추출 세션과 그 세션의 interrupt를 실제 서버에서 본다. 단위 테스트 `test/memory/extractor.test.ts`의 가짜 세션
// (record_fact 재전송과 terminate, omo 원본 2253abb938 #16615 `facts-engine-boundary.test.ts:359`)은 여기서 본 동작을 따른다.
// 1. 사용자 turn이 정상으로 끝나면 facts 추출기가 내부 작업 세션(parentID 없음)을 한 번 돌린다. 그 세션의 모델 step 하나는 record_fact
//    호출 여러 개를 함께 보내고, 결과를 받은 다음 step에서 끝난다. run은 큐 항목을 빼고 fact를 커밋한다.
// 2. 추출 세션은 자식 세션이 아니므로 opencode가 사용자 세션에 `<background-result>`를 넣지 않는다. 그래서 추출은 사용자 세션의
//    입력마다 많아야 한 번이다(모델이 todo를 열어 두면 todo 이어가기의 synthetic 입력이 같은 실행에 들어가 settle이 하나 더 생긴다).
//    (자식 세션이던 때의 실측: 추출마다 사용자 세션이 깨어나고 그 settle이 다시 추출을 시작해 150초에 20번 넘게 돌았다.)
// 3. 도구가 실행 중인 세션을 interrupt하면 그 실행은 interrupted로 끝나고 session.wait가 돌아오며, 그 뒤 모델 step은 없다.
//    facts terminate는 record_fact 실행 안에서 이 interrupt를 부른다(`src/memory/extractor.ts`).
// 실제 모델이 거부된 호출을 같은 인자로 다시 보내게 할 수는 없다(날짜를 틀리게 쓰라고 대화에서 정해도 모델은 오늘 날짜로 고쳤다).
// 그래서 재전송은 단위 테스트가 정하고, 이 시나리오는 그 테스트가 기대는 opencode 동작만 본다.

// 추출기가 바로 돌도록 settle 한 번마다 실행한다(E36과 같은 설정).
export const E53_OPTIONS = { memory: { facts: { debounce_settles: 1 } } }
const TURN = "Two project facts for the record: The project uses Bun. The project lints with Biome. Reply with the single word OK and call no tools."
const SLOW_TOOL = "Run the shell command `sleep 60` with the shell tool, then reply with the single word DONE."
const EXTRACTION_DEADLINE_MS = 150_000

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  check(result.status === 0, `git ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout.trim()
}

const factFiles = (repo: string) => {
  const dir = join(repo, "notes", "facts")
  return existsSync(dir) ? readdirSync(dir).map((name) => readFileSync(join(dir, name), "utf8")).join("\n") : ""
}

export async function e53(host: QaHost) {
  // 준비: memory 도구로 쓴 적이 없는 identity
  const { paths } = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  const queue = new FactsQueue({ identityPaths: paths })
  const talk = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()

  // 실행 1: 사용자 turn 하나
  await host.prompt(talk, TURN)
  const talkSession = await host.client.session.get({ sessionID: talk.sessionID }, host.options)
  check(isRecord(talkSession) && talkSession.outcome === "succeeded", "the user turn did not succeed")
  const committed = await until(async () => {
    if (!factFiles(paths.repo).includes("Bun")) return undefined
    return (await queue.listPending()).length === 0 ? true : undefined
  }, EXTRACTION_DEADLINE_MS, host.options.signal)

  // 확인 1, 2: 실패해도 증거가 남도록 확인 전에 모두 모은다
  host.observations.factFiles = factFiles(paths.repo)
  host.observations.pendingAfter = (await queue.listPending()).length
  host.observations.factsCommit = existsSync(paths.repo) ? git(paths.repo, "log", "-1", "--format=%an%n%B") : undefined
  const failures = join(paths.factsQueue, "failures.json")
  host.observations.failures = existsSync(failures) ? JSON.parse(readFileSync(failures, "utf8")) : null
  const seen = await host.client.rpc.call({ rpcID: "qa-tool-probe", method: "sessions", location: { directory: host.env.work }, input: {} }, host.options)
  const seenIDs = isRecord(seen.output) && Array.isArray(seen.output.sessionIDs) ? (seen.output.sessionIDs as string[]) : []
  host.observations.seenSessionIDs = seenIDs
  const childID = seenIDs.find((sessionID) => sessionID !== talk.sessionID)
  check(childID !== undefined, "no extraction session made a model request")
  host.observations.childID = childID
  const requests = await host.contexts({ sessionID: childID }, "childRequests")
  const tools = await host.toolEvents({ sessionID: childID }, "childToolEvents")
  host.observations.childRequestShape = requests.map((request) => ({
    tools: request.tools,
    messages: request.messages.map((message) => ({ role: message.role, results: message.results })),
  }))
  host.observations.childEvents = feed.events
    .filter((event) => JSON.stringify(event.data ?? {}).includes(childID))
    .map((event) => ({ type: event.type, data: event.data }))
  host.observations.talkInbox = feed.events
    .filter((event) => event.type === "session.inbox.enqueued" && JSON.stringify(event.data).includes(talk.sessionID))
    .map((event) => event.data)

  check(!JSON.stringify(host.observations.talkInbox).includes("background-result"), "the facts run put a background result into the user session")
  const talkInputs = (host.observations.talkInbox as unknown[]).length
  check(seenIDs.length - 1 <= talkInputs, `${seenIDs.length - 1} extraction sessions ran for ${talkInputs} user-session inputs`)
  check(committed === true, "the facts run did not commit a recorded fact and drain its queue entry")
  check(host.observations.failures === null || JSON.stringify(host.observations.failures).includes('"entries":[]'), "the facts run left a failure record")
  check(tools.some((event) => event.hook === "after" && event.tool === "record_fact" && event.status === "completed"), "the child recorded no fact")

  // 실행 2: 도구가 실행 중인 세션을 interrupt한다
  const slow = await host.createSession()
  await host.client.session.prompt({ sessionID: slow.sessionID, text: SLOW_TOOL }, host.options)
  const started = await until(async () => {
    const events = await host.toolEvents(slow, "slowToolEvents")
    const shell = events.filter((event) => event.tool === "shell")
    return shell.some((event) => event.hook === "before") && !shell.some((event) => event.hook === "after") ? true : undefined
  }, 60_000, host.options.signal)
  check(started === true, "the model did not start a shell call to interrupt")
  const interruptAt = feed.events.length
  await host.client.session.interrupt({ sessionID: slow.sessionID }, host.options)
  await host.idle({ sessionID: slow.sessionID })
  const slowSession = await host.client.session.get({ sessionID: slow.sessionID }, host.options)
  host.observations.slowOutcome = isRecord(slowSession) ? slowSession.outcome : undefined
  host.observations.slowEventsAfterInterrupt = feed.events.slice(interruptAt)
    .filter((event) => JSON.stringify(event.data ?? {}).includes(slow.sessionID))
    .map((event) => ({ type: event.type, data: event.data }))
  await host.toolEvents(slow, "slowToolEvents")

  // 확인 3
  check(host.observations.slowOutcome === "interrupted", `the interrupted session ended ${String(host.observations.slowOutcome)}`)
  const afterInterrupt = host.observations.slowEventsAfterInterrupt as Array<{ type: string }>
  const interruptedAt = afterInterrupt.findIndex((event) => event.type === "session.execution.interrupted")
  check(interruptedAt !== -1, "the interrupted session emitted no session.execution.interrupted")
  check(!afterInterrupt.slice(interruptedAt).some((event) => event.type === "session.step.started"), "a model step started after the interrupt")
}
