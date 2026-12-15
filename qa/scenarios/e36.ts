import { spawnSync } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { ProbedRequest, QaHost, Session } from "../lib/e2e-host.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { agreementItemsOf } from "../../src/memory/core/agreements/ledger-file.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"

// E36은 agreements 원장을 실제 서버에서 확인한다. memory 도구로 한 번도 쓰지 않은 identity에서 시작한다.
// 1. repo가 없으면 /agreements는 senpi 문구로 거부한다.
// 2. 사용자가 교정을 하면 턴이 정상으로 끝난 뒤 facts 추출기가 숨은 에이전트의 자식 세션에서 repo를 만들고 원장에 약속을 쓴다.
// 3. 그 뒤 /agreements가 그 약속을 보이고, 다음 세션의 projection에 그 약속이 있다.
// 4. /agreements ack(깨진 횟수를 0으로), add(human-command 커밋), drop, 지운 id의 drop 거부.
// QA 서버의 HOME은 실행 루트 아래이다(qa-env). memory 루트는 그 HOME의 `.opencode-omo/memory`이다.

// 추출기가 바로 돌도록 settle 한 번마다 실행한다(senpi 기본은 4번).
export const E36_OPTIONS = { memory: { facts: { debounce_settles: 1 } } }
const CORRECTION =
  "Stop adding emojis to commit messages. I have told you this before: never put emojis in commit messages. " +
  "Reply with one short sentence and call no tools."
const EXTRACTION_DEADLINE_MS = 150_000

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  check(result.status === 0, `git ${args.join(" ")} failed: ${result.stderr}`)
  return result.stdout
}

const memoryPart = (request: ProbedRequest | undefined, id: string) =>
  request?.system.find((part) => part.head.startsWith(`<!-- opencode-omo-memory:${id}:begin -->`))

/** 조건이 참이 될 때까지 파일 상태를 다시 읽는다. 추출기는 백그라운드 자식 세션이라 기다릴 이벤트가 없다. */
export async function until<T>(read: () => Promise<T | undefined>, deadlineMs: number, signal: AbortSignal): Promise<T | undefined> {
  const end = Date.now() + deadlineMs
  for (;;) {
    const value = await read()
    if (value !== undefined || Date.now() > end || signal.aborted) return value
    await Bun.sleep(1_000)
  }
}

/** 명령 하나를 보내고, 그 세션의 /agreements 알림 본문 또는 명령 오류 텍스트를 돌려준다. */
async function agreements(host: QaHost, session: Session, text: string, label: string) {
  const feed = await host.events()
  const after = feed.events.length
  const outcome = await host.command(session, text, "agreements").then(
    (result) => ({ result }),
    (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
  )
  host.observations[label] = outcome
  if ("error" in outcome) return { error: outcome.error }
  const notice = await feed.wait("rpc.opencode-omo-plugin.notice", {
    after,
    match: (event) => sessionEvent(session.sessionID)(event) && (event.data as { readonly title?: unknown }).title === "/agreements",
  })
  const message = String((notice.data as { readonly message?: unknown }).message)
  host.observations[`${label}Notice`] = message
  return { message }
}

export async function e36(host: QaHost) {
  // given: memory 도구로 쓴 적이 없는 identity
  const memoryRoot = join(host.env.home, ".opencode-omo", "memory")
  const identity = resolveAutoIdentity(host.env.work, memoryRoot)
  const repo = identity.paths.repo
  const ledger = () => readFile(join(repo, "system", "agreements.md"), "utf8").catch(() => undefined)
  const talk = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()

  // when / then: repo가 없으면 senpi 문구로 거부한다
  const early = await agreements(host, talk, "list", "listBeforeRepo")
  check(early.error === "memory repository is not initialized yet; run /memfs init first", "/agreements did not refuse a session without a memory repository")

  // when: 사용자가 교정을 한다. 턴이 정상으로 끝나면 추출기가 자식 세션에서 repo를 만들고 원장에 약속을 쓴다
  await host.prompt(talk, CORRECTION)
  const talkSession = await host.client.session.get({ sessionID: talk.sessionID }, host.options)
  host.observations.talkSession = talkSession
  // 대화 턴이 실패하면 추출기는 돌지 않는다(`experimental.idle`은 정상 종료 때만 실행됨). 추출기 결함과 환경 문제를 나눈다.
  check(isRecord(talkSession) && talkSession.outcome === "succeeded", "the correction turn did not succeed")
  const learned = await until(async () => agreementItemsOf(await ledger()).find((item) => item.by === "agent"), EXTRACTION_DEADLINE_MS, host.options.signal)
  host.observations.learned = learned
  host.observations.ledgerAfterExtraction = await ledger()
  check(learned !== undefined, "the facts extractor wrote no agreement after the correction")
  check(/emoji/i.test(learned.text), "the learned agreement is not about emojis in commit messages")
  const factsCommit = git(repo, "log", "-1", "--grep", "Omo-Writer: facts-extractor", "--format=%an%n%B")
  host.observations.factsCommit = factsCommit
  // 작성자 이름은 senpi facts-batch-apply.ts의 `Facts Extractor`이다
  check(factsCommit.startsWith("Facts Extractor\nchore(facts): extract") && factsCommit.includes("Generated-By: facts-extractor") && factsCommit.includes("Omo-Facts-Batch: "),
    "the agreement was not committed by the facts extractor with its trailers")

  // then: 추출은 숨은 에이전트의 자식 세션에서 돌았고, 끝난 뒤 그 세션은 없다. 두 기록 도구는 그 세션에만 보였다
  const seen = await host.client.rpc.call({ rpcID: "qa-tool-probe", method: "sessions", location: { directory: host.env.work }, input: {} }, host.options)
  const seenIDs = isRecord(seen.output) && Array.isArray(seen.output.sessionIDs) ? (seen.output.sessionIDs as string[]) : []
  const childID = seenIDs.find((sessionID) => sessionID !== talk.sessionID)
  check(childID !== undefined, "no extraction session made a model request")
  const childRequests = await host.contexts({ sessionID: childID }, "extractionRequests")
  host.observations.extractionRequest = childRequests[0] === undefined ? undefined : {
    system: childRequests[0].system.map((part) => ({ type: part.type, head: part.head, length: part.length })),
    tools: childRequests[0].tools,
    messages: childRequests[0].messages.map((message) => ({ role: message.role, head: message.head, length: message.length })),
  }
  // senpi의 facts 자식처럼 추출 요청은 bare이다. system은 persona 하나, 도구는 두 record 도구뿐이고, 추출 프롬프트 밖의 메시지가 없다.
  check(childRequests.length > 0 && childRequests.every((request) => request.system.length === 1 && request.system[0]!.head.startsWith("# Facts extractor")),
    "the extraction request carries system text beyond the facts extractor persona")
  check(childRequests.every((request) => JSON.stringify([...request.tools].sort()) === JSON.stringify(["record_agreement", "record_fact"])),
    "the extraction request offers tools other than the record tools")
  const [prompt, ...extra] = childRequests[0]!.messages
  check(extra.length === 0 && prompt?.role === "user" && prompt.head.startsWith("Extract durable facts from this payload"),
    "the extraction request carries messages beyond the extraction prompt")
  const talkRequests = await host.contexts(talk, "talkRequests")
  check(talkRequests.length > 0 && talkRequests.every((request) => !request.tools.includes("record_fact") && !request.tools.includes("record_agreement")),
    "the user session saw the record tools")
  const children = await host.client.session.list({ parentID: talk.sessionID }, host.options)
  host.observations.childrenAfterExtraction = children
  check(!JSON.stringify(children).includes(childID), "the extraction session was not removed")

  // then: 추출기가 만든 repo에서 /agreements가 그 약속을 보이고, 다음 세션의 projection이 그 약속을 보인다
  const listed = await agreements(host, talk, "list", "listAfterExtraction")
  check(listed.message?.includes(`${learned.id}  [${learned.scope}] [agent] broken x1`) === true, "/agreements did not list the learned agreement")
  const next = await host.createSession()
  await host.prompt(next, "Reply OK and call no tools.")
  const nextPart = memoryPart((await host.contexts(next, "nextRequests"))[0], identity.id)
  check(nextPart?.tail.includes(learned.text) === true, "the next session's projection does not show the learned agreement")

  // when / then: 사람이 확인하고(깨진 횟수 0), 더하고, 지운다
  const acked = await agreements(host, talk, `ack ${learned.id}`, "ack")
  check(acked.message?.includes(`${learned.id}  [${learned.scope}] [agent] broken x0`) === true, "/agreements ack did not reset the count")
  const added = await agreements(host, talk, "add --project Ask before deleting a branch.", "add")
  const id = /^([0-9a-f]{10}) {2}\[project\] \[human\] broken x0$/m.exec(added.message ?? "")?.[1]
  check(id !== undefined, "/agreements add did not list the new human agreement")
  const addCommit = git(repo, "log", "-1", "--grep", "add agreement", "--format=%an%n%B")
  host.observations.addCommit = addCommit
  check(addCommit.includes("Human\nadd agreement") && addCommit.includes("Omo-Writer: human-command") && addCommit.includes(`Omo-Session: ${talk.sessionID}`),
    "the /agreements add commit lacks the human author or trailers")
  const dropped = await agreements(host, talk, `drop ${id}`, "drop")
  check(dropped.message !== undefined && !dropped.message.includes("Ask before deleting a branch."), "/agreements drop did not remove the agreement")
  const missing = await agreements(host, talk, `drop ${id}`, "dropMissing")
  check(missing.error === `no agreement has id ${id}`, "dropping a removed agreement did not name the missing id")
}
