import { execFileSync } from "node:child_process"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { resolveAutoIdentity } from "../../src/memory/core/identity/resolve.ts"
import { sanitizeSessionFilename } from "../../src/memory/core/recall/ledger.ts"
import { RECALL_CUSTOM_TYPE } from "../../src/memory/recall-notice.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, isRecord, type ProbedRequest, type QaHost, type Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { E57_OPTIONS } from "./e57.ts"

export const E58_OPTIONS = { ...E57_OPTIONS, memory: {
  ...E57_OPTIONS.memory, recall: { ...E57_OPTIONS.memory.recall, max_items: 2 },
} }

const IDLE = {
  path: "notes/canary.md",
  topic: "Kubernetes progressive canary rollout readiness",
  hint: "The runbook records that the canary error threshold is exactly 0.37 percent.",
}
const TOOL = {
  path: "notes/vacuum.md",
  topic: "PostgreSQL vacuum freeze transaction age",
  hint: "The runbook records that vacuum review starts at 713 million transactions.",
}
const COMPACT = {
  path: "notes/tls.md",
  topic: "TLS certificate rotation expiry monitoring",
  hint: "The runbook records that the expiry alarm fires at 29 days.",
}
const NEXT = "Reply with exactly DONE. Do not call tools or repeat any reference material."
const RESULT = "E58_READ_FIXTURE"
const BLOCK = /<recalled-memory source=/

const recalls = (request: ProbedRequest) => request.messages.filter(message => BLOCK.test(message.tail))
const hasRecall = (request: ProbedRequest) => recalls(request).length > 0 ||
  BLOCK.test(JSON.stringify(request.system)) || request.messages.some(message => BLOCK.test(JSON.stringify(message.results)))
type Message = ProbedRequest["messages"][number]
const toolResult = (message: Message, marker: string) => message.role === "tool" &&
  message.results.some(result => result.name === "read" && result.blocks.some(block => block.includes(marker)))
const matches = (request: ProbedRequest | undefined, tool = false) => {
  if (!request || recalls(request).length !== (tool ? 2 : 1)) return false
  const after = (note: typeof IDLE, anchor: (message: Message) => boolean) => {
    const index = request.messages.findIndex(anchor)
    const block = request.messages[index + 1]
    return index >= 0 && block?.role === "user" && block.tail.startsWith(`<recalled-memory source="[[${note.path}]]">`) &&
      block.tail.includes(note.hint) && block.tail.endsWith("</recalled-memory>")
  }
  return after(IDLE, message => message.role === "user" && message.tail === NEXT) &&
    (!tool || after(TOOL, message => toolResult(message, RESULT)))
}

// E58은 대기 파일로 수락 시점을 확인하고 요청 프로브로 전달 시점을 따로 확인한다.
export async function e58(host: QaHost) {
  const { paths } = resolveAutoIdentity(host.env.work, join(host.env.home, ".opencode-omo", "memory"))
  await mkdir(join(paths.repo, "notes"), { recursive: true })
  for (const { path, topic, hint } of [IDLE, TOOL, COMPACT]) {
    await writeFile(join(paths.repo, path), `---\ndescription: ${topic}\n---\n\n# ${topic}\n\n${hint}\n`)
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: paths.repo })
  git("init", "-q")
  git("add", "notes")
  git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "Seed E58 notes")
  const fixture = join(host.env.work, "e58-fixture.txt")
  const secondFixture = join(host.env.work, "e58-follow-up.txt")
  await writeFile(fixture, `${RESULT}\n`)
  await writeFile(secondFixture, "E58_SECOND_READ\n")
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const parent = await host.createSession()
  const feed = await host.events()
  const parentEvent = sessionEvent(parent.sessionID)
  const executions = () => feed.events.filter(event => event.type === "session.execution.started" && parentEvent(event))
  const pending = join(paths.recallPending, `${sanitizeSessionFilename(parent.sessionID)}.json`)

  async function control(action: string, note?: typeof IDLE) {
    const reply = await host.client.rpc.call({
      rpcID: "qa-tool-probe", method: "e58", location: { directory: host.env.work },
      input: { action, sessionID: parent.sessionID, ...(note && { path: note.path, hint: note.hint }) },
    }, host.options)
    check(isRecord(reply.output), "invalid E58 probe response")
    return reply.output
  }

  async function waitGate(key: "toolHeld" | "childHeld" | "compactionHeld") {
    check(await until(async () => (await control("status"))[key] === true ? true : undefined, 30_000, host.options.signal),
      `the E58 probe never reached ${key}`)
  }

  async function accepted(note: typeof IDLE, label: string) {
    const payload = await until(async () => {
      const text = await readFile(pending, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
        return undefined
      })
      return text === undefined ? undefined : JSON.parse(text) as unknown
    }, 35_000, host.options.signal)
    host.observations[label] = payload
    check(isRecord(payload) && payload.sessionId === parent.sessionID && Array.isArray(payload.nudges) &&
      payload.nudges.some(nudge => isRecord(nudge) && nudge.path === note.path && nudge.hint === note.hint), `${label}: kibitzer did not accept the expected nudge`)
  }

  await control("arm-idle", IDLE)
  await host.prompt(parent, `Acknowledge this topic: ${IDLE.topic}. ${NEXT}`)
  await waitGate("childHeld")
  const beforeIdle = await host.contexts(parent, "beforeIdleAcceptance")
  check(beforeIdle.length === 1 && beforeIdle.every(request => !hasRecall(request)) && executions().length === 1,
    "the opening user turn did not have exactly one clean primary request")
  await control("child")
  await accepted(IDLE, "idleAccepted")

  // 힌트가 대기 중일 때 제목과 일회성 생성을 실제로 실행한다. 둘 다 대기 파일을 소비하면 안 된다.
  const beforeTitle = await host.contexts(parent, "titleBeforeRegenerate", host.env.work, "title")
  await host.client.session.update({ sessionID: parent.sessionID, title: "" }, host.options)
  const title = await until(async () => {
    const requests = await host.contexts(parent, "titleWhilePending", host.env.work, "title")
    return requests.length > beforeTitle.length ? requests.slice(beforeTitle.length) : undefined
  }, 30_000, host.options.signal)
  check(title && title.every(request => !hasRecall(request)), "regenerated title did not run cleanly while recall was pending")
  const generated = await host.client.session.generate({ sessionID: parent.sessionID, prompt: NEXT }, host.options)
  host.observations.generatedWhilePending = generated.text
  const generate = await host.contexts(parent, "generateWhilePending", host.env.work, "generate")
  check(generate.length === 1 && generate.every(request => !hasRecall(request)), "generate did not run cleanly while recall was pending")
  await accepted(IDLE, "stillPendingAfterAuxiliary")
  const afterIdle = await host.contexts(parent, "afterIdleAcceptance")
  host.observations.idleExecutions = executions()
  check(afterIdle.length === beforeIdle.length && executions().length === 1, "the idle nudge started a standalone turn")

  await host.prompt(parent, NEXT)
  const delivery = (await host.contexts(parent, "idleDelivery")).slice(afterIdle.length)
  check(delivery.length === 1 && matches(delivery[0]), "the next user prompt did not receive exactly one hidden idle nudge after its user message")
  const deliveredTranscript = await host.transcript(parent, "afterIdleDelivery")
  const hasMetadata = (messages: typeof deliveredTranscript) => messages.some(message =>
    message.type === "user" && typeof message.metadata?.[RECALL_CUSTOM_TYPE] === "string" &&
    message.metadata[RECALL_CUSTOM_TYPE].includes(IDLE.hint))
  function visibleIsClean(messages: typeof deliveredTranscript, expectedTurns: number) {
    const users = messages.filter(message => message.type === "user")
    check(users.length === expectedTurns && users.every(message => !BLOCK.test(message.text) &&
      ![IDLE, TOOL, COMPACT].some(note => message.text.includes(note.hint))) &&
      !messages.some(message => message.type === "synthetic"), "the transcript contains a visible recall message or unexpected user turn")
  }
  visibleIsClean(deliveredTranscript, 2)

  await control("arm-tool", TOOL)
  const inFlight = host.prompt(parent, `For ${TOOL.topic}, call read with the absolute path "${fixture}". ` +
    `Only after the first result arrives, call read with the absolute path "${secondFixture}". Do not call the tools in parallel. ` +
    "After both read results arrive, reply exactly DONE. Do not call any other tools or repeat any reference material.")
  void inFlight.catch(() => {})
  try {
    await waitGate("toolHeld")
    await waitGate("childHeld")
    await control("child")
    await accepted(TOOL, "acceptedWithToolHeld")
    const inFlightEvents = await host.toolEvents(parent, "heldToolEvents")
    check(inFlightEvents.length === 1 && inFlightEvents[0]?.hook === "before" && inFlightEvents[0].tool === "read",
      "the nudge was not pending between the tool's before and after hooks")
    const held = (await host.contexts(parent, "requestsWhileToolHeld")).slice(afterIdle.length + delivery.length)
    check(held.length === 1 && matches(held[0]), "the held tool's preceding primary request did not have just the anchored canary block")
  } finally {
    await control("child")
    await control("tool")
    await inFlight
  }
  const toolTurn = (await host.contexts(parent, "toolDelivery")).slice(afterIdle.length + delivery.length)
  const toolEvents = await host.toolEvents(parent, "toolEventsAfterRelease")
  host.observations.executionsAfterTool = executions()
  check(toolEvents.length === 4 && [0, 2].every(index => toolEvents[index]?.hook === "before" &&
    toolEvents[index]?.tool === "read" && toolEvents[index + 1]?.hook === "after" &&
    toolEvents[index + 1]?.id === toolEvents[index]?.id && toolEvents[index + 1]?.status === "completed") &&
    executions().length === 3, "the sequential reads did not complete in the original turn")
  check(toolTurn.length === 3 && matches(toolTurn[1], true) && matches(toolTurn[2], true) &&
    toolTurn[2]?.messages.some(message => toolResult(message, "E58_SECOND_READ")),
  "the sequential tool requests did not retain one canary block after its input and one vacuum block after the first result")
  const originalTranscript = await host.transcript(parent, "afterToolDelivery")
  visibleIsClean(originalTranscript, 3)

  host.observations.restart = await host.restart()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const restartedTranscript = await host.transcript(parent, "afterRestart")
  visibleIsClean(restartedTranscript, 3)
  const fork = await host.client.session.fork({ sessionID: parent.sessionID }, host.options)
  const branch: Session = { sessionID: fork.id, directory: parent.directory }
  const forkTranscript = await host.transcript(branch, "afterFork")
  visibleIsClean(forkTranscript, 3)
  await host.prompt(parent, NEXT)
  await host.prompt(branch, NEXT)
  const restartedRequests = await host.contexts(parent, "restartPrimary")
  const forkRequests = await host.contexts(branch, "forkPrimary")
  check(restartedRequests.length === 1 && forkRequests.length === 1, "restart or fork primary request did not run exactly once")
  const inputAnchor = (messages: typeof deliveredTranscript) => messages.find(message =>
    message.type === "user" && typeof message.metadata?.[RECALL_CUSTOM_TYPE] === "string" &&
    message.metadata[RECALL_CUSTOM_TYPE].includes(IDLE.hint))?.id
  const toolAnchor = (request: ProbedRequest | undefined) => {
    const message = request?.messages[request.messages.findIndex(message => toolResult(message, RESULT)) - 1]
    return message && "id" in message && typeof message.id === "string" ? message.id : undefined
  }
  host.observations.persistence = {
    originalMetadata: hasMetadata(deliveredTranscript),
    restartedMetadata: hasMetadata(restartedTranscript),
    forkMetadata: hasMetadata(forkTranscript),
    inputAnchors: [inputAnchor(originalTranscript), inputAnchor(restartedTranscript), inputAnchor(forkTranscript)],
    toolAnchors: [toolAnchor(toolTurn[1]), toolAnchor(restartedRequests[0]), toolAnchor(forkRequests[0])],
    restartedPrimary: recalls(restartedRequests[0]!).map(message => message.tail),
    forkPrimary: recalls(forkRequests[0]!).map(message => message.tail),
  }
  check(hasMetadata(deliveredTranscript) && inputAnchor(originalTranscript) === inputAnchor(restartedTranscript) &&
    !!inputAnchor(forkTranscript) && inputAnchor(forkTranscript) !== inputAnchor(originalTranscript),
    "restart or fork did not preserve the original input recall metadata as expected")
  check(!!toolAnchor(toolTurn[1]) && toolAnchor(toolTurn[1]) === toolAnchor(restartedRequests[0]) &&
    !!toolAnchor(forkRequests[0]) && toolAnchor(forkRequests[0]) !== toolAnchor(toolTurn[1]),
    "restart or fork did not preserve or remap the tool-result assistant ID as expected")
  check(matches(restartedRequests[0], true) && matches(forkRequests[0]),
    "restart must have both anchored blocks; fork must have only the anchored canary block")

  // 수락한 새 힌트가 대기 중인 상태에서 수동 압축을 연다. 압축에는 이 힌트도 이전 힌트도 보내지 않는다.
  await control("arm-idle", COMPACT)
  await host.prompt(parent, `Acknowledge this topic: ${COMPACT.topic}. ${NEXT}`)
  await waitGate("childHeld")
  await control("child")
  await accepted(COMPACT, "acceptedBeforeCompaction")
  const savedTitles = await host.contexts(parent, "titleBeforeStoredRegenerate", host.env.work, "title")
  await host.client.session.update({ sessionID: parent.sessionID, title: "" }, host.options)
  const storedTitle = await until(async () => {
    const requests = await host.contexts(parent, "titleWithStoredRecall", host.env.work, "title")
    return requests.length > savedTitles.length ? requests.slice(savedTitles.length) : undefined
  }, 30_000, host.options.signal)
  check(storedTitle?.every(request => !hasRecall(request)), "title replayed a stored recall block")
  await host.client.session.generate({ sessionID: parent.sessionID, prompt: NEXT }, host.options)
  const storedGenerate = await host.contexts(parent, "generateWithStoredRecall", host.env.work, "generate")
  check(storedGenerate.length === 1 && !hasRecall(storedGenerate[0]!), "generate replayed a stored recall block")
  await accepted(COMPACT, "stillPendingBeforeCompaction")
  // 압축 요청을 멈춘다. 플러그인의 `compaction` 훅은 이미 지났다. 그 훅이 힌트를 지우면 안 되고, 압축이 끝난 뒤에만 지워야 한다.
  await control("arm-compaction")
  // 위의 재시작이 처음 사건 스트림을 닫았다. 재시작 뒤의 스트림을 쓴다.
  const live = await host.events()
  const compacted = live.events.length
  try {
    await host.client.session.compact({ sessionID: parent.sessionID }, host.options)
    await waitGate("compactionHeld")
    await accepted(COMPACT, "pendingWhileCompactionHeld")
  } finally {
    await control("compaction")
  }
  await live.wait("session.compaction.ended", { after: compacted, match: parentEvent })
  await host.idle(parent)
  const cleared = await until(async () => await readFile(pending, "utf8").then(() => undefined, (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return true
  }), 30_000, host.options.signal)
  check(cleared === true, "the pending hint survived the finished compaction")
  const compaction = await host.contexts(parent, "compactionRequests", host.env.work, "compaction")
  check(compaction.length > 0 && compaction.every(request => !hasRecall(request)), "compaction did not run cleanly")
}
