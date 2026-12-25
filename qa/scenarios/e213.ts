import { readFile } from "node:fs/promises"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"

// E213은 agreements를 끈 설정에서 facts 추출 요청의 도구를 실제 서버에서 본다(#20). 추출 세션의 요청에는 그 run의 도구인
// record_fact만 있고 record_agreement는 없다. system은 persona 하나이다. `test/memory/extractor.test.ts`의 agreements 끔 테스트가
// 여기서 본 요청 모양(opencode가 등록된 두 record 도구를 context 훅에 넘김)을 따른다.
//
// E214는 추출 도중 관리 서비스가 SIGKILL로 죽고 추출 기한(15분) 안에 다시 켜질 때 opencode의 부팅 재개가 그 추출 turn을 다시
// 돌리는지 본다(#26). 사용자 서비스처럼 `opencode serve --service`로 켜고, 플러그인은 처음부터 설정에 있다. opencode는 관리
// 서비스 모드에서만 부팅 때 claim이 남은 세션을 다시 실행한다(`packages/server/src/process.ts`의 `installRestartContinuity`).
//
// E215은 클라이언트가 `POST /api/session {agent: "memory-facts"}`로 만든 세션(내부 작업 표시 없음)에서 turn 하나를 돌린다(#26).
// opencode에서 `hidden`은 기본 에이전트 선택에서만 빠지므로 이런 세션을 만들 수 있다. 추출기는 이 세션을 재개된 추출 세션으로 보고 지우면 안 된다.
// `test/memory/extractor.test.ts`의 표시 없는 세션 테스트가 여기서 본 동작을 따른다.

export const E213_OPTIONS = { memory: { facts: { debounce_settles: 1 }, agreements: { enabled: false } } }
export const E214_OPTIONS = { memory: { facts: { debounce_settles: 1 } } }
const TURN = "Two project facts for the record: The project uses Bun. The project lints with Biome. Reply with the single word OK and call no tools."
const INTERNAL_KEY = "opencode-omo-plugin.internal"
const FACTS_PURPOSE = "memory-facts"
const EXTRACTION_DEADLINE_MS = 150_000
// opencode `packages/core/src/session/execution/restart.ts`의 `CONTINUE_AFTER_SERVER_RESTART`이다.
const RESTART_NOTICE = "The server restarted while you were working."
// 재개는 부팅 sweep에서 바로 시작한다. 모델 turn 하나가 끝나기에 넉넉한 관찰 시간이다.
const RESUME_WINDOW_MS = 120_000

async function probedSessions(host: QaHost) {
  const seen = await host.client.rpc.call({ rpcID: "qa-tool-probe", method: "sessions", location: { directory: host.env.work }, input: {} }, host.options)
  return isRecord(seen.output) && Array.isArray(seen.output.sessionIDs) ? seen.output.sessionIDs as string[] : []
}

async function internalSessions(host: QaHost, purpose = FACTS_PURPOSE) {
  const listed = await host.client.session.list({ directory: host.env.work }, host.options)
  return listed.data
    .filter((session) => (session.metadata as Record<string, unknown> | undefined)?.[INTERNAL_KEY] === purpose)
    .map((session) => session.id)
}

/**
 * 모델 요청을 본 세션 중 사용자 세션과 kibitzer 상주 세션이 아닌 세션(추출 세션)이다. kibitzer도 사용자 turn 뒤에 모델 요청을
 * 보낸다(E54 재실행의 첫 시도가 그 세션을 골랐다). 추출 세션은 곧 지워지므로 목록의 표시로 고르지 않고 상주 세션을 뺀다.
 */
export async function extractionSession(host: QaHost, talk: { readonly sessionID: string }) {
  const kibitzer = await internalSessions(host, "memory-kibitzer")
  return (await probedSessions(host)).find((sessionID) => sessionID !== talk.sessionID && !kibitzer.includes(sessionID))
}

// session.context의 메시지를 역할, 시각, 텍스트 머리로 줄인다.
function digest(messages: unknown) {
  const list = Array.isArray(messages) ? messages : isRecord(messages) && Array.isArray(messages.data) ? messages.data : []
  return list.filter(isRecord).map((message) => {
    const content = Array.isArray(message.content) ? message.content.filter(isRecord) : []
    const text = typeof message.text === "string" ? message.text : content.map((part) => typeof part.text === "string" ? part.text : "").join("")
    return { type: String(message.type), created: isRecord(message.time) ? message.time.created : undefined, head: text.slice(0, 120) }
  })
}

export async function e213(host: QaHost) {
  const talk = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.prompt(talk, TURN)
  const childID = await until(() => extractionSession(host, talk), EXTRACTION_DEADLINE_MS, host.options.signal)
  check(childID !== undefined, "no extraction session made a model request")
  host.observations.childID = childID
  const requests = await host.contexts({ sessionID: childID }, "extractionRequests")
  host.observations.extractionRequests = requests.map((request) => ({ tools: request.tools, system: request.system.map((part) => part.head.slice(0, 40)) }))
  check(requests.length > 0, "the extraction session has no probed request")
  check(requests.every((request) => JSON.stringify(request.tools) === JSON.stringify(["record_fact"])), "the extraction request with agreements off offers tools other than record_fact")
  check(requests.every((request) => request.system.length === 1 && request.system[0]!.head.startsWith("# Facts extractor")), "the extraction request carries system text beyond the facts extractor persona")
  const talkRequests = await host.contexts(talk, "talkRequests")
  check(talkRequests.every((request) => !request.tools.includes("record_fact") && !request.tools.includes("record_agreement")), "the user session saw the record tools")
}

export async function e214(host: QaHost) {
  const talk = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")

  // 실행 1: 사용자 turn 하나. 그 settle이 추출 세션을 만들고, 그 세션이 모델 요청을 보내면 바로 서버를 SIGKILL로 죽인다.
  // 모델 요청을 본 세션 중 추출 표시가 있는 세션을 고른다(첫 실행의 두 번째 시도에서 다른 세션을 골랐다).
  await host.prompt(talk, TURN)
  const childID = await until(async () => {
    const marked = await internalSessions(host)
    return (await probedSessions(host)).find((sessionID) => marked.includes(sessionID))
  }, EXTRACTION_DEADLINE_MS, host.options.signal)
  check(childID !== undefined, "no extraction session made a model request")
  host.observations.childID = childID
  host.observations.beforeKill = digest(await host.transcript({ sessionID: childID }, "beforeKill"))
  const { stoppedAt } = await host.restart({ graceful: false })
  host.observations.stoppedAt = stoppedAt

  // 확인 1: SIGKILL 뒤에도 추출 세션이 남았다(기한 안이므로 플러그인 sweep은 지우지 않는다).
  const left = await internalSessions(host)
  host.observations.internalAfterRestart = left
  check(left.includes(childID), "the extraction session did not survive the kill")

  // 실행 2: 재시작한 서버가 그 세션의 turn을 다시 돌리는지 본다. opencode는 부팅 때 그 세션에 restart 안내 메시지를 넣고 turn을
  // 다시 실행한다. 추출기는 그 turn의 첫 모델 요청 전에 세션을 지워야 한다. 그 turn이 끝나거나 세션이 없어질 때까지 기다린다.
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const read = async () => {
    const session = await host.client.session.get({ sessionID: childID }, host.options).then((value) => value as unknown, () => undefined)
    const time = isRecord(session) && isRecord(session.time) ? session.time : undefined
    const messages = session === undefined ? [] : digest(await host.transcript({ sessionID: childID }, "afterRestart").catch(() => []))
    return { exists: session !== undefined, busy: time?.busy !== undefined, outcome: isRecord(session) ? session.outcome : undefined, messages }
  }
  // `time.busy`는 turn이 끝나도 남는다(첫 실행의 영수증). 그래서 restart 안내 뒤의 `idle` 항목으로 turn의 끝을 본다.
  const settled = await until(async () => {
    const state = await read()
    const notice = state.messages.findIndex((message) => message.head.startsWith(RESTART_NOTICE))
    return !state.exists || (notice >= 0 && state.messages.slice(notice).some((message) => message.type === "idle")) ? state : undefined
  }, RESUME_WINDOW_MS, host.options.signal)
  const state = settled ?? await read()
  host.observations.afterRestart = state
  const contexts = await host.contexts({ sessionID: childID }, "resumedRequests")
  host.observations.resumedRequests = contexts.map((request) => ({ at: request.at, tools: request.tools }))
  const http = await host.client.rpc.call({ rpcID: "qa-tool-probe", method: "httpEvents", location: { directory: host.env.work }, input: { sessionID: childID } }, host.options)
  const httpEvents = isRecord(http.output) && Array.isArray(http.output.events) ? http.output.events.filter(isRecord) : []
  host.observations.resumedHttp = httpEvents
  // 세션이 없어지면 기록이 없다. 그래서 재개된 turn을 추출기가 본 증거는 서버 로그의 추출기 줄이다.
  const removedLine = (await readFile(host.env.serverLog, "utf8")).split("\n").find((line) => line.includes(`facts: removed the resumed extraction session ${childID}`))
  host.observations.removedLine = removedLine?.slice(0, 300)

  // 확인 2: 재시작한 서버는 남은 추출 세션의 turn을 모델까지 보내지 않고, 그 세션을 지운다.
  check(settled !== undefined, "the leftover extraction session neither ended a resumed turn nor went away")
  check(removedLine !== undefined, "the extractor did not see a resumed turn of the leftover extraction session")
  check(!httpEvents.some((event) => event.kind === "primary"), `the restarted server sent ${httpEvents.filter((event) => event.kind === "primary").length} model HTTP event(s) for the leftover extraction session`)
  check(!state.exists, "the leftover extraction session was not removed after the resumed turn")
}

export async function e215(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const created = await host.env.request("/api/session", { method: "POST", body: JSON.stringify({ location: { directory: host.env.work }, agent: FACTS_PURPOSE }) })
  check(isRecord(created) && isRecord(created.data) && typeof created.data.id === "string", "invalid created memory-facts session")
  const client = { sessionID: created.data.id, directory: host.env.work }
  host.observations.clientID = client.sessionID
  host.observations.created = { agent: created.data.agent, metadata: created.data.metadata ?? null }
  await host.prompt(client, "Reply with the single word OK.").catch((error: unknown) => {
    host.observations.promptError = String(error)
  })
  const requests = await host.contexts(client, "clientRequests")
  host.observations.clientRequests = requests.map((request) => ({ tools: request.tools, system: request.system.map((part) => part.head.slice(0, 40)) }))
  const session = await host.client.session.get({ sessionID: client.sessionID }, host.options).then((value) => value as unknown, () => undefined)
  host.observations.afterTurn = isRecord(session) ? { exists: true, outcome: session.outcome } : { exists: false }
  const removedLine = (await readFile(host.env.serverLog, "utf8")).split("\n").find((line) => line.includes(`facts: removed the resumed extraction session ${client.sessionID}`))
  host.observations.removedLine = removedLine?.slice(0, 300)

  check(requests.length > 0, "the memory-facts client session made no model request")
  check(session !== undefined, "the unmarked memory-facts session was removed")
  check(removedLine === undefined, "the extractor took the unmarked memory-facts session for a resumed extraction session")
  check(requests.every((request) => !request.tools.includes("record_fact") && !request.tools.includes("record_agreement")), "the unmarked memory-facts session saw the record tools")
}
