import { Database } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { internalSessionMetadata } from "../../src/internal-session.ts"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { loadKibitzerPersona } from "../../src/memory/core/recall/assets/assets.ts"
import { kibitzerSidecarSessionDir, KIBITZER_WAKES_FILENAME } from "../../src/memory/kibitzer/observe-paths.ts"
import type { KibitzerWakeRecord } from "../../src/memory/kibitzer/observe-record.ts"
import { KIBITZER_AGENT } from "../../src/memory/kibitzer/task-runtime.ts"
import { sessionEvent, type EventReceipt } from "../lib/e2e-events.ts"
import { check, isRecord, type QaHost, type Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"

// E57은 실제 서버에서 부모와 kibitzer의 분리, 상주 세션 재사용, 삭제, 비공개 감사 파일을 확인한다.
export const E57_OPTIONS = {
  disabled_tools: ["todo"],
  backstop: false,
  memory: {
    facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false },
    recall: { enabled: true, category: "quick" },
  },
  categories: { quick: { model: "openai/gpt-6-luna" } },
}

const FIRST = "Kubernetes canary rollout checklist"
const SECOND = "PostgreSQL vacuum freeze maintenance"
const START = `Acknowledge this topic: ${FIRST}. Reply DONE and do not call tools.`
// 가짜 키. 후보 description은 redactUrl만 거치므로 이 모양은 seed에 원문으로 들어간다. senpi 모양 마스킹은 이 모양을 가린다.
const FAKE_KEY = "hf_e57qafakeE57QAFAKE00"
const CHILD_TOOLS = ["grep", "memory", "nudge", "read", "session_entries"]
const INTERNAL_MARK = internalSessionMetadata(KIBITZER_AGENT)
const isKibitzer = (info: { readonly metadata?: Readonly<Record<string, unknown>> }) =>
  Object.entries(INTERNAL_MARK).every(([key, value]) => info.metadata?.[key] === value)

async function seed(repo: string) {
  await mkdir(join(repo, "notes"), { recursive: true })
  for (const [name, topic, body] of [
    ["canary", FIRST, "Compare the canary error rate with the stable deployment before each rollout step."],
    ["vacuum", SECOND, "Check the transaction age before scheduling a vacuum freeze."],
  ] as const) {
    const description = name === "canary" ? `${topic} (QA fake key ${FAKE_KEY})` : topic
    await writeFile(join(repo, "notes", `${name}.md`), `---\ndescription: ${description}\n---\n\n# ${topic}\n\n${body}\n`)
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo })
  git("init", "-q")
  git("add", "notes")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Seed recall notes")
}

async function jsonLines<T>(path: string): Promise<T[]> {
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return ""
  })
  return text.trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as T)
}

function childCreations(feed: EventReceipt, after: number) {
  return feed.events.slice(after).flatMap(item => item.type === "session.created" && isKibitzer(item.data) ? [item.data] : [])
}

async function verifyChild(host: QaHost, sessionID: string, label: string) {
  const info = await host.client.session.get({ sessionID }, host.options)
  host.observations[`${label}Session`] = info
  check(info.parentID === undefined && info.agent === KIBITZER_AGENT && isKibitzer(info), "kibitzer was not a marked, parentless internal session")
  const requests = await host.contexts({ sessionID }, `${label}Requests`)
  check(requests.length > 0, "the kibitzer made no model request")
  const personaDigest = createHash("sha256").update(loadKibitzerPersona()).digest("hex")
  for (const request of requests) {
    check(JSON.stringify([...request.tools].sort()) === JSON.stringify(CHILD_TOOLS), "the kibitzer request did not carry exactly its five scoped tools")
    const [system] = request.system
    check(request.system.length === 1 && system?.type === "text" && system.sha256 === personaDigest,
      "the kibitzer request system was not exactly its persona")
  }
  return requests
}

async function verifyMain(host: QaHost, feed: EventReceipt, session: Session, turns: number) {
  const messages = await host.transcript(session, `parentTranscriptAfter${turns}`)
  const requests = await host.contexts(session, `parentRequestsAfter${turns}`)
  check(messages.filter(message => message.type === "user").length === turns, "the parent transcript has an unexpected number of user messages")
  // 시스템과 도구 설명은 결과 태그를 예로 쓴다. 실제 대화 메시지만 검사한다.
  check(!/<background-result\b/i.test(JSON.stringify([messages, ...requests.map(request => request.messages)])), "the parent received a background result")
  check(!messages.some(message => message.type === "synthetic"), "the parent received an unexpected synthetic message")
  check(requests.length >= turns && requests.every(request => {
    const catalog = request.system.find(part => part.head.startsWith("# Code Mode"))?.tail ?? ""
    // opencode는 사용자 memory 도구를 execute 카탈로그에 둔다. 기본 read와 grep은 직접 호출한다.
    return ["read", "grep", "execute"].every(name => request.tools.includes(name)) &&
      /^- memory \(1 tool,/m.test(catalog) &&
      !catalog.includes("omo_kibitzer_") && request.tools.every(name => !name.startsWith("omo_kibitzer_"))
  }), "the parent did not retain its own tools")
  const executions = feed.events.filter(event => event.type === "session.execution.started" && sessionEvent(session.sessionID)(event))
  host.observations[`parentExecutionsAfter${turns}`] = executions
  check(executions.length === turns && (turns !== 1 || requests.length === 1), "a kibitzer wake opened an extra parent turn")
}

export async function e57(host: QaHost) {
  const { paths } = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  await seed(paths.repo)
  const fixture = join(host.env.work, "postgresql-vacuum-freeze.txt")
  await writeFile(fixture, "E57_WORKSPACE_READ_OK\n")
  // 두 번째 입력은 두 번째 노트와 일치하는 낱말이 없다. 그 경로는 첫 read의 결과에만 있다. 그래서 그 노트의 wake는 두 번째 read 호출에서만 온다.
  const pointer = join(host.env.work, "e57-pointer.txt")
  await writeFile(pointer, `${fixture}\n`)
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  const parent = await host.createSession()
  const after = feed.events.length
  const dir = kibitzerSidecarSessionDir(paths.recall, parent.sessionID)
  const wakesPath = join(dir, KIBITZER_WAKES_FILENAME)
  const childPath = join(dir, "child.jsonl")
  async function waitWakes(path: string, count: number, label: string) {
    const wakes = await until(async () => {
      const records = await jsonLines<KibitzerWakeRecord>(path)
      host.observations[label] = records
      return records.length >= count ? records : undefined
    }, 45_000, host.options.signal)
    check(wakes !== undefined, `the expected kibitzer wake did not settle: ${label}`)
    return wakes
  }

  await host.prompt(parent, START)
  const first = await waitWakes(wakesPath, 1, "inputWakes")
  const opened = childCreations(feed, after)
  check(opened.length === 1 && first.length === 1 && first[0]?.wake === 1 &&
    first[0].sessionId === parent.sessionID && first[0].candidateCount === 1 && first[0].steered === 0 && !first[0].diagnostic,
    "one matching, no-tool input did not start exactly one child and one wake")
  const childID = opened[0]!.sessionID
  check(opened[0]!.parentID === undefined, "the child creation event has a parentID")
  const initial = await verifyChild(host, childID, "inputChild")
  check(initial[0]?.messages.some(message => message.role === "user" && message.tail.includes("notes/canary.md")),
    "the seed request did not carry the matching note")
  check((await host.toolEvents(parent, "inputParentTools")).length === 0, "the input-only parent turn called a tool")
  await verifyMain(host, feed, parent, 1)

  const toolPrompt = `Call read exactly once on the absolute path "${pointer}". The file holds one absolute path; call read exactly once on that path. ` +
    "Then reply DONE without any other tools."
  check(!/postgres|vacuum|freeze|maintenance/i.test(toolPrompt), "the control input names the second note")
  await host.prompt(parent, toolPrompt)
  const second = await waitWakes(wakesPath, 2, "toolTurnWakes")
  const hookEvents = await host.toolEvents(parent, "toolTurnParentTools")
  const reads = [0, 2].map(index => ({ before: hookEvents[index], after: hookEvents[index + 1] }))
  check(hookEvents.length === 4 && reads.every(({ before, after }) => before?.hook === "before" && before.tool === "read" &&
    after?.hook === "after" && after.id === before.id && after.status === "completed") &&
    JSON.stringify(reads[0]?.before?.input).includes("e57-pointer.txt") && JSON.stringify(reads[1]?.before?.input).includes("postgresql-vacuum-freeze.txt") &&
    JSON.stringify(reads[1]?.after?.content).includes("E57_WORKSPACE_READ_OK"),
    "the tool turn did not read the pointer and then the fixture through the parent's own read tool")
  const followUps = await verifyChild(host, childID, "toolTurnChild")
  check(followUps.length > initial.length && childCreations(feed, after).length === 1, "follow-up did not reuse the original kibitzer session")
  await verifyMain(host, feed, parent, 2)

  const auditFiles = await Promise.all([dir, wakesPath, childPath].map(async path => {
    const info = await stat(path)
    return { path: relative(paths.runtime, path), mode: info.mode & 0o777, directory: info.isDirectory(), file: info.isFile() }
  }))
  host.observations.auditFiles = auditFiles
  check(auditFiles.every(entry => entry.path.startsWith("recall/sidecars/")) && auditFiles[0]?.directory && auditFiles[0].mode === 0o700 &&
    auditFiles.slice(1).every(entry => entry.file && entry.mode === 0o600), "the identity audit directory or files are not private")

  const deletedAt = feed.events.length
  await host.client.session.remove(parent, host.options)
  await feed.wait("session.deleted", { after: deletedAt, match: sessionEvent(childID) })
  const afterDelete = await host.client.session.list({}, host.options)
  check(!afterDelete.data.some(info => info.id === parent.sessionID || info.id === childID), "deleting the parent did not remove the child")
  // 삭제 뒤에는 기존 세션에 새 wake가 생기지 않는다. 마지막 감사 줄까지 세어서 before 한 번의 상한을 본다.
  const finalWakes = await jsonLines<KibitzerWakeRecord>(wakesPath)
  const childAudit = await jsonLines<{ kind: string; source?: string }>(childPath)
  host.observations.finalWakes = finalWakes
  host.observations.childAudit = childAudit.map(({ kind, source }) => ({ kind, source }))
  check(finalWakes.length === 2 &&
    finalWakes.every((wake, i) => wake.sessionId === parent.sessionID && wake.generation === 1 && wake.wake === i + 1) &&
    finalWakes[1]!.steered === 0 && finalWakes[1]!.candidateCount >= 1,
    "the non-matching input woke the child, or the matching read call did not start exactly one wake")
  check(childAudit.some(row => row.kind === "input" && row.source === "seed") &&
    childAudit.some(row => row.kind === "input" && row.source === "follow_up"), "the child JSONL did not record seed and follow-up inputs")
  // 도구 호출이 깨운 wake의 입력만 두 번째 노트를 싣는다. 입력 wake(seed)는 그 노트를 싣지 않는다.
  const childRows = await jsonLines<{ kind: string; source?: string; text?: string }>(childPath)
  const toolWake = childRows.filter(row => row.kind === "input" && row.text?.includes("notes/vacuum.md"))
  host.observations.toolCallWakeInputs = toolWake.map(({ source }) => source)
  check(toolWake.length >= 1 && toolWake.every(row => row.source !== "seed") &&
    !childRows.some(row => row.kind === "input" && row.source === "seed" && row.text?.includes("notes/vacuum.md")),
    "the second note did not reach the child through a wake that the read call started")
  // omo처럼 자식 기록은 원문이다. 부모 쪽 wake 기록에는 이 값이 없다.
  const childText = await readFile(childPath, "utf8")
  const wakesText = await readFile(wakesPath, "utf8")
  host.observations.childRawKey = childText.split("\n").filter(line => line.includes(FAKE_KEY)).map(line => {
    const at = line.indexOf(FAKE_KEY)
    return { kind: (JSON.parse(line) as { kind: string }).kind, excerpt: line.slice(Math.max(0, at - 120), at + FAKE_KEY.length + 40) }
  })
  check(childText.includes(FAKE_KEY), "the child JSONL did not keep the seed text raw")
  check(!wakesText.includes(FAKE_KEY), "the wake record holds the raw fake key")

  const survivor = await host.createSession()
  const beforeRestart = feed.events.length
  await host.prompt(survivor, START)
  const survivorDir = kibitzerSidecarSessionDir(paths.recall, survivor.sessionID)
  await waitWakes(join(survivorDir, KIBITZER_WAKES_FILENAME), 1, "restartParentWakes")
  const [resident] = childCreations(feed, beforeRestart)
  check(resident !== undefined && childCreations(feed, beforeRestart).length === 1, "no unique resident kibitzer to check at shutdown")
  await verifyChild(host, resident.sessionID, "restartChild")
  host.observations.restart = await host.restart({ afterStop() {
    // 부팅 정리가 시작할 수 없는 시점에 영구 세션 테이블을 읽는다.
    const db = new Database(String(host.env.env.OPENCODE_DB), { readonly: true })
    try {
      const session = db.query("SELECT id FROM session_v2 WHERE id = ?")
      const parent = session.get(survivor.sessionID)
      const child = session.get(resident.sessionID)
      host.observations.sessionsAtStop = { parent, child }
      check(parent !== null && child === null, "the old server stopped without deleting its kibitzer")
    } finally {
      db.close()
    }
  } })
  const restartedParent = await host.client.session.get({ sessionID: survivor.sessionID }, host.options)
  const restarted = await host.client.session.list({}, host.options)
  host.observations.sessionsAfterRestart = restarted.data.map(info => info.id)
  check(restartedParent.id === survivor.sessionID && !restarted.data.some(info => info.id === resident.sessionID),
    "server restart did not remove the resident child while keeping its parent")
}
