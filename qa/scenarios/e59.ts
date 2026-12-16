import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { GitMemoryRepo } from "../../src/memory/core/git/repo.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { sanitizeSessionFilename } from "../../src/memory/core/recall/ledger.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, isRecord, type ProbedRequest, type QaHost } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { E58_OPTIONS } from "./e58.ts"

export const E59_OPTIONS = E58_OPTIONS

const NOTES = [
  { path: "notes/canary.md", topic: "Kubernetes progressive canary rollout readiness", hint: "The canary error threshold is exactly 0.37 percent.", marker: "0.37 percent" },
  { path: "notes/vacuum.md", topic: "PostgreSQL vacuum freeze transaction age", hint: "The vacuum review starts at 713 million transactions.", marker: "713 million transactions" },
] as const
const NEXT = "Reply with exactly DONE. Do not call tools or repeat any reference material."
const topicPrompt = (topic: string) => `Acknowledge this topic: ${topic}. ${NEXT}`
const countLines = (request: ProbedRequest) => request.messages.flatMap(message =>
  message.tail.split("\n").filter(line => line.includes("earlier messages were compacted out of the live context")))
const countLine = (n: number) =>
  `- ${n} earlier messages were compacted out of the live context; what still matters from them arrives on its own as <recalled-memory> blocks`

// E59는 실제 메시지 목록으로 두 압축의 유지 경계와 안내에 표시한 수를 대조한다.
export async function e59(host: QaHost) {
  const { paths, id } = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  // recall은 임시 identity 저장소의 HEAD에서만 후보를 읽는다.
  await new GitMemoryRepo({ dir: paths.repo, agentId: id }).init({
    seedFiles: NOTES.map(({ path, topic, hint }) => ({
      relativePath: path, content: `---\ndescription: ${topic}\n---\n\n# ${topic}\n\n${hint}\n`,
    })),
  })
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  const parent = await host.createSession()
  const fixture = join(host.env.work, "e59-count-fixture.txt")
  await writeFile(fixture, "E59_COUNT_FIXTURE\n")
  const parentEvent = sessionEvent(parent.sessionID)
  const pendingPath = join(paths.recallPending, `${sanitizeSessionFilename(parent.sessionID)}.json`)
  const pending = () => readFile(pendingPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return undefined
  })
  const noteControl = async (action: string, note?: (typeof NOTES)[number]) => {
    const { output } = await host.client.rpc.call({
      rpcID: "qa-tool-probe", method: "e58", location: { directory: host.env.work },
      input: { action, sessionID: parent.sessionID, ...(note && { path: note.path, hint: note.hint }) },
    }, host.options)
    check(isRecord(output), "invalid nudge probe response")
    return output
  }
  const accept = async (note: (typeof NOTES)[number], label: string) => {
    try {
      check(await until(async () => (await noteControl("status")).childHeld === true ? true : undefined, 30_000, host.options.signal),
        "the kibitzer did not reach its first request")
    } finally {
      await noteControl("child")
    }
    const text = await until(pending, 35_000, host.options.signal)
    const payload: unknown = text === undefined ? undefined : JSON.parse(text)
    host.observations[label] = payload
    check(isRecord(payload) && payload.sessionId === parent.sessionID && Array.isArray(payload.nudges),
      "the kibitzer did not persist a nudge before compaction")
    const picked: unknown = payload.nudges.find(nudge => isRecord(nudge) && nudge.path === note.path)
    check(isRecord(picked) && typeof picked.hint === "string" && picked.hint.includes(note.marker),
      "the kibitzer did not accept a factual nudge for the expected path")
    return picked.hint
  }
  const children = () => feed.events.flatMap(event =>
    event.type === "session.created" && event.data.agent === "memory-kibitzer" ? [event.data] : [])

  await noteControl("arm-idle", NOTES[0])
  await host.prompt(parent, topicPrompt(NOTES[0].topic))
  await host.prompt(parent, `Call read exactly once with the absolute path "${fixture}". After the result, reply exactly DONE. Do not call any other tools.`)
  await host.prompt(parent, `Turn three. ${NEXT}`)
  const firstHint = await accept(NOTES[0], "firstPendingAccepted")
  const opening = await host.contexts(parent, "primaryBeforeCompaction")
  check(opening.length === 4 && opening.every(request => countLines(request).length === 0),
    "the uncompressed session did not have three turns and one tool continuation without a count line")
  const [child] = children()
  check(child && children().length === 1 && child.parentID === undefined, "no unique parentless kibitzer session was created")
  await host.idle({ sessionID: child.sessionID })

  async function compactThenPrompt(round: number, previous: number, text: string, excluded: readonly string[]) {
    const before = await host.contexts(parent, `before${round}`)
    const cursor = feed.events.length
    // 압축 요청을 멈춘 동안에도 힌트는 대기 중이어야 한다. 플러그인의 `compaction` 훅은 이미 지났다.
    await noteControl("arm-compaction")
    let heldPending: string | undefined
    try {
      await host.client.session.compact({ sessionID: parent.sessionID }, host.options)
      check(await until(async () => (await noteControl("status")).compactionHeld === true ? true : undefined, 30_000, host.options.signal),
        "the compaction request never reached the probe")
      heldPending = await pending()
    } finally {
      await noteControl("compaction")
    }
    host.observations[`pendingWhileCompactionHeld${round}`] = heldPending ?? null
    // 이번 압축 전에 받은 힌트(마지막)는 아직 대기 중이다. 그 전 힌트는 앞 압축이 이미 지웠다.
    check(heldPending?.includes(excluded.at(-1)!) === true, "the compaction hook took the pending hint before the compaction finished")
    const ended = await feed.wait("session.compaction.ended", { after: cursor, match: parentEvent })
    check(ended.type === "session.compaction.ended" && ended.data.reason === "manual", "manual compaction did not finish")
    await host.idle(parent)
    const pendingBeforePrompt = await pending()
    await host.prompt(parent, text)
    // `ended` 사건은 구독으로 온다. 그 처리 전에는 파일이 남아 있을 수 있다(관측만 한다). 다음 주 요청은 압축을 먼저 처리하므로
    // 그 요청 뒤에는 압축 전 힌트가 대기 파일에도 요청에도 없어야 한다.
    const pendingAfterPrompt = await pending()
    const requests = (await host.contexts(parent, `primaryAfter${round}`)).slice(before.length)
    const compactRequests = await host.contexts(parent, `compactionAfter${round}`, host.env.work, "compaction")
    const { data: list } = await host.client.message.list({ sessionID: parent.sessionID, order: "asc", limit: 100 }, host.options)
    host.transcripts[`fullHistoryAfter${round}`] = list
    const latest = list.findLast(message => message.type === "compaction" && message.status === "completed")
    check(latest && typeof latest.metadata?.keepID === "string" && latest.metadata.keepID === ended.metadata?.keepID,
      "the completed compaction has no verifiable kept boundary")
    const index = list.findIndex(message => message.id === latest.metadata?.keepID)
    check(index >= 0 && index < list.indexOf(latest), "kept boundary not found before the compaction in full message history")
    const dropped = list.slice(0, index).filter(message => message.type === "user" || message.type === "assistant")
    // d47: senpi는 완료·실패 도구 결과를 별도 메시지 항목에 둔다.
    const finishedTools = dropped.flatMap(message => message.type === "assistant"
      ? message.content.flatMap(part => part.type === "tool" && (part.state.status === "completed" || part.state.status === "error")
        ? [{ messageID: message.id, name: part.name, status: part.state.status }] : [])
      : [])
    check(finishedTools.length === 1 && finishedTools[0]?.name === "read" && finishedTools[0].status === "completed",
      "the kept boundary did not exclude exactly one completed parent read")
    const expected = dropped.length + finishedTools.length
    const [next] = requests
    check(next && requests.length === 1, "the parent did not make exactly one next primary request")
    const gapMs = next.at - ended.created
    host.observations[`round${round}`] = {
      ended: ended.created, nextPrimary: next.at, gapMs, keepID: latest.metadata.keepID,
      expected, droppedIDs: dropped.map(message => message.id), finishedTools, countLines: countLines(next),
      pendingBeforePrompt: pendingBeforePrompt ?? null, pendingAfterPrompt: pendingAfterPrompt ?? null,
    }
    check(gapMs >= 0, "the next primary request preceded compaction end")
    check(!excluded.some(hint => pendingAfterPrompt?.includes(hint)) && compactRequests.length === round &&
      !JSON.stringify([next.messages, ...compactRequests.map(request => request.messages)]).includes("<recalled-memory source=") &&
      !excluded.some(hint => JSON.stringify([next.messages, ...compactRequests.map(request => request.messages)]).includes(hint)),
    "a pre-compaction nudge remained pending or appeared in a request")
    check(expected > previous && countLines(next).length === 1 && countLines(next)[0] === countLine(expected),
      `compaction ${round}: expected the exact accumulated count ${expected}, saw ${JSON.stringify(countLines(next))}`)
    return expected
  }

  const childBefore = await host.contexts(child, "childBeforeCompaction")
  await noteControl("arm-idle", NOTES[1])
  const first = await compactThenPrompt(1, 0, topicPrompt(NOTES[1].topic), [firstHint])
  const secondHint = await accept(NOTES[1], "secondPendingAccepted")
  await host.idle({ sessionID: child.sessionID })
  const childAfter = await host.contexts(child, "sameChildFollowUp")
  check(children().length === 1 && childAfter.length > childBefore.length, "compaction did not keep and reuse the original kibitzer")
  await compactThenPrompt(2, first, NEXT, [firstHint, secondHint])
  const resident = await host.client.session.get({ sessionID: child.sessionID }, host.options)
  host.observations.residentAfterCompactions = resident.id
  check(resident.id === child.sessionID && resident.agent === "memory-kibitzer" && children().length === 1,
    "the same kibitzer was not resident after the second compaction")

  // 이 새 세션의 압축 이력은 fork가 가져왔다. 플러그인은 이 세션의 압축 전 문맥을 보지 않았다.
  const fork = await host.client.session.fork({ sessionID: parent.sessionID }, host.options)
  const branch = { sessionID: fork.id, directory: parent.directory }
  const inherited = await host.transcript(branch, "unobservedHistory")
  check(inherited.some(message => message.type === "compaction" && message.status === "completed"),
    "the unobserved session did not inherit a completed compaction")
  await host.prompt(branch, NEXT)
  const unobserved = await host.contexts(branch, "unobservedPrimary")
  check(unobserved.length === 1 && countLines(unobserved[0]!).length === 0,
    "an unobserved compaction produced a count line")
}
