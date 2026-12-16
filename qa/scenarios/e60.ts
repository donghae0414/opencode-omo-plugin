import { Database } from "bun:sqlite"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { internalSessionMetadata } from "../../src/internal-session.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { KIBITZER_WAKES_FILENAME, kibitzerSidecarSessionDir } from "../../src/memory/kibitzer/observe-paths.ts"
import { KIBITZER_AGENT } from "../../src/memory/kibitzer/task-runtime.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, isRecord, type QaHost, type Session } from "../lib/e2e-host.ts"
import { memoryCommand } from "./e37.ts"

export const E60_OPTIONS = {
  disabled_tools: ["todo"],
  backstop: false,
  memory: {
    facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false },
    recall: { enabled: false },
  },
}

const QUERY = "quartzfinch"
const AUDIT_ONLY = "auditfinch"
const ACK = "Reply with just OK. Do not repeat the label or call tools."

// 실제 사용자 입력의 메시지 ID와 시각을 기다린 뒤 읽는다.
async function turn(host: QaHost, session: Session, text: string, label: string) {
  const feed = await host.events()
  const after = feed.events.length
  const { id } = await host.prompt(session, text)
  await feed.wait("session.execution.succeeded", { after, match: sessionEvent(session.sessionID) })
  const messages = await host.transcript(session, label)
  const message = messages.find(item => item.id === id)
  check(message?.type === "user" && message.text === text, `${label}: user turn did not reach the transcript`)
  return { sessionID: session.sessionID, id: message.id, created: message.time.created, text }
}

type Hit = Awaited<ReturnType<typeof turn>>

function rankedText(hits: readonly Hit[]) {
  const entries = hits.map(({ sessionID, id, created, text }, index) => [
    `${index + 1}. session ${sessionID} · ${new Date(created).toISOString()} · user`,
    `   user ${text.replace(/quartzfinch/i, match => `**${match}**`)}`,
    `   entry ${id}`,
  ].join("\n"))
  return [`# Search: "${QUERY}" - ${hits.length} results`, ...entries].join("\n\n")
}

// 실제 저장소에서 대화 세션의 바인딩을 양성 대조군으로 쓴다. SQLite에는 읽기만 한다.
function bindingState(host: QaHost, visible: Session, command: Session) {
  using db = new Database(String(host.env.env.OPENCODE_DB), { readonly: true })
  const key = db.query("SELECT 1 FROM kv WHERE key GLOB ?")
  const bound = ({ sessionID }: Session) => key.get(`plugin:*:memory-binding:${sessionID}`) !== null
  return { visible: bound(visible), command: bound(command) }
}

export async function e60(host: QaHost) {
  const visible = await host.createSession()
  await host.plugin()
  const archived = await host.createSession()
  const command = await host.createSession()
  const feed = await host.events()
  const commandEvent = sessionEvent(command.sessionID)

  const first = await turn(host, visible, `QuartzFinch is the first label. ${ACK}`, "visibleFirst")
  const olderTie = await turn(host, archived, `${QUERY} is the older archive label. ${ACK}`, "archivedFirst")
  const newerTie = await turn(host, archived, `${QUERY} is the newer archive label. ${ACK}`, "archivedSecond")
  const laterMatch = await turn(host, visible, `The second label is ${QUERY}. ${ACK}`, "visibleSecond")
  check(first.created < olderTie.created && olderTie.created < newerTie.created && newerTie.created < laterMatch.created,
    "the fixture does not distinguish relevance order from newest-first order")
  await host.client.session.update({ sessionID: archived.sessionID, archived: true }, host.options)

  const metadata = internalSessionMetadata(KIBITZER_AGENT)
  const internal = await host.client.session.create({
    location: { directory: host.env.work }, metadata,
  }, host.options)
  const internalHit = await turn(host, { sessionID: internal.id, directory: host.env.work },
    `${QUERY} is the private child label. ${ACK}`, "internalTranscript")
  const { data: sessions } = await host.client.session.list({}, host.options)
  const archivedInfo = sessions.find(item => item.id === archived.sessionID)
  const internalInfo = sessions.find(item => item.id === internal.id)
  host.observations.excludedSessions = { archivedInfo, internalInfo, internalHit }
  check(archivedInfo?.time.archived !== undefined, "the archived fixture is not archived in OpenCode")
  check(internalInfo !== undefined && internalInfo.parentID === undefined && internalInfo.time.archived === undefined &&
    Object.entries(metadata).every(([key, value]) => internalInfo.metadata?.[key] === value),
    "the internal fixture is not a marked, unarchived, parentless session")

  // 감사 경로에만 별도 낱말을 넣는다. 같은 낱말이 대화에는 없다.
  const { paths } = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  const auditDir = kibitzerSidecarSessionDir(paths.recall, visible.sessionID)
  await mkdir(auditDir, { recursive: true, mode: 0o700 })
  const audit = await Promise.all([KIBITZER_WAKES_FILENAME, "child.jsonl"].map(async name => {
    const path = join(auditDir, name)
    await writeFile(path, JSON.stringify({ text: `${QUERY} ${AUDIT_ONLY} ${name}` }) + "\n", { mode: 0o600 })
    return { name, text: await readFile(path, "utf8") }
  }))
  host.observations.auditFixtures = audit

  const before = bindingState(host, visible, command)
  host.observations.bindingBefore = before
  check(before.visible && !before.command, "the command session was not unbound before /search")
  check((await host.transcript(command, "commandBefore")).length === 0, "the command session already had a transcript")

  async function search(args: string, label: string, expected: string, count: number) {
    // E37과 같은 명령 경로를 쓴다. kind는 원본 RPC 알림에서 읽는다.
    const after = feed.events.length
    const result = await memoryCommand(host, command, "search", args, label)
    const notice = feed.events.slice(after).find(event => event.type === "rpc.opencode-omo-plugin.notice" &&
      commandEvent(event) && isRecord(event.data) && event.data.title === "/search")
    const data: unknown = notice?.data
    check(isRecord(data) && typeof data.message === "string" && data.variant === "info", `${label}: missing /search info notice (${result.error ?? "no command error"})`)
    host.observations[`${label}Notice`] = {
      data, count, characters: data.message.length, bytes: Buffer.byteLength(data.message), lines: data.message.split("\n").length,
    }
    check(count > 0 ? data.kind === "search" : !Object.hasOwn(data, "kind"), `${label}: unexpected notice kind`)
    check(data.message === expected, `${label}: result text, hit set, or order differs from omo`)
  }

  // 첫 위치가 이른 일치가 먼저 온다. 같은 위치에서는 최근 메시지가 먼저 온다.
  await search(QUERY, "visibleSearch", rankedText([first, laterMatch]), 2)
  await search(`${QUERY} --include-hidden`, "includeHiddenSearch", rankedText([newerTie, olderTie, first, laterMatch]), 4)
  for (const [label, flags] of [["default", ""], ["hidden", " --include-hidden"]] as const) {
    await search(`${AUDIT_ONLY}${flags}`, `noMatch-${label}`, `No matches for "${AUDIT_ONLY}".`, 0)
  }
  const empty = await memoryCommand(host, command, "search", "", "emptySearch")
  check(empty.error === "usage: /search <query> [--include-hidden]", "/search did not reject an empty query")

  const after = bindingState(host, visible, command)
  host.observations.bindingAfter = after
  check(after.visible && !after.command, "/search bound the command session")
  check((await host.transcript(command, "commandAfter")).length === 0 &&
    !feed.events.some(event => event.type === "session.execution.started" && commandEvent(event)), "/search started a model turn")
}
