import { readFile } from "node:fs/promises"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, type QaHost, type Session } from "../lib/e2e-host.ts"
import { E69_CONFIG } from "./e69.ts"

/** E69와 같은 창(64,000, 임계 35,200)이다. opencode 자체 자동 압축은 꺼서, 취소 뒤의 압축은 플러그인 자동 시점만 부를 수 있다. */
export const E78_CONFIG = E69_CONFIG
const THRESHOLD = 35_200
const PROACTIVE = "<custom-instructions>\nProactively compact before the next agent turn.\n</custom-instructions>"

const filler = (marker: string, chars: number) => `${marker} `.padEnd(chars, "filler words for sizing this message ")

/** 서버 로그의 플러그인 `compaction queued` 줄이다. 플러그인이 기록한 inbox ID를 보여 준다. */
async function queuedIDs(host: QaHost, sessionID: string): Promise<string[]> {
  const log = await readFile(host.env.serverLog, "utf8")
  return log.split("\n").flatMap((line) => {
    const match = /opencode-omo-plugin: compaction queued (\{.*\})/.exec(line)
    if (!match) return []
    const entry = JSON.parse(match[1]!) as { readonly sessionID: string; readonly inboxID: string }
    return entry.sessionID === sessionID ? [entry.inboxID] : []
  })
}

async function usage(host: QaHost, session: Session): Promise<number> {
  const { data } = await host.client.message.list({ sessionID: session.sessionID, order: "asc", limit: 200 }, host.options)
  const last = data.findLast((message) => message.type === "assistant" && message.tokens !== undefined)
  check(last?.type === "assistant" && last.tokens, "no measured assistant response")
  return last.tokens.input + last.tokens.cache.read + last.tokens.cache.write
}

// E78은 사용자가 큐의 플러그인 압축을 취소한 뒤(`session.inbox.cancel`) 플러그인 자동 압축이 다시 도는지 본다(PR #30 재리뷰 발견 1).
export async function e78(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  const session = await host.createSession()
  const mine = sessionEvent(session.sessionID)
  await host.prompt(session, "Remember the codeword ALPHA-4410. Reply with exactly OK and call no tools.")

  // given: 도구가 오래 도는 턴. 그 동안 넣은 압축 항목은 다음 모델 호출 경계까지 큐에서 기다린다
  const busyCursor = feed.events.length
  await host.client.session.prompt({
    sessionID: session.sessionID,
    text: "Use your shell tool to run exactly `sleep 40` (one call, no other commands), then reply with exactly DONE.",
  }, host.options)
  await feed.wait("session.step.ended", { after: busyCursor, match: mine })

  // when: `/compact`가 압축을 큐에 넣고, 사용자가 그 항목을 취소한다
  const queueCursor = feed.events.length
  await host.command(session, "", "compact")
  const enqueued = await feed.wait("session.inbox.enqueued", {
    after: queueCursor,
    match: (event) => mine(event) && (event.data as { readonly item?: { readonly type?: string } }).item?.type === "compaction",
  })
  const inboxID = (enqueued.data as { readonly inboxID: string }).inboxID
  const recorded = await queuedIDs(host, session.sessionID)
  host.observations.enqueued = enqueued.data
  host.observations.recordedBeforeCancel = recorded
  check(recorded.at(-1) === inboxID, `the plugin recorded ${JSON.stringify(recorded)}, but opencode queued ${inboxID}`)
  await host.client.session.inbox.cancel({ sessionID: session.sessionID, inboxID }, host.options)
  const cancelled = await feed.wait("session.inbox.cancelled", { after: queueCursor, match: mine })
  host.observations.cancelled = cancelled.data
  check((cancelled.data as { readonly inboxID: string }).inboxID === inboxID, "the cancelled event does not carry the queued compaction's inbox ID")
  await host.idle(session)
  const busyEvents = feed.events.slice(queueCursor).filter(mine)
  host.observations.busyEvents = busyEvents.map((event) => ({ type: event.type, data: event.data }))
  check(!busyEvents.some((event) => event.type === "session.compaction.started"), "a compaction still ran after the queued item was cancelled")

  // when: 사용량 + 새 입력이 임계를 넘는 입력
  const before = await usage(host, session)
  host.observations.usageBeforeTrigger = before
  check(before < THRESHOLD, `the session is already over the threshold (${before})`)
  const triggerCursor = feed.events.length
  await host.prompt(session, `${filler("More notes. Remember the codeword BRAVO-2290.", (THRESHOLD - before + 3_000) * 4)}\nReply with exactly OK and call no tools.`)

  // then: 플러그인 자동 시점이 압축을 다시 요청했고, 그 압축은 새로 기록한 inbox ID로 시작해 끝났다
  const after = (await queuedIDs(host, session.sessionID)).slice(recorded.length)
  host.observations.recordedAfterCancel = after
  check(after.length === 1, `expected one new plugin compaction request after the cancel, saw ${JSON.stringify(after)}`)
  const triggerEvents = feed.events.slice(triggerCursor).filter(mine)
  host.observations.triggerEvents = triggerEvents.map((event) => ({ type: event.type, data: event.data }))
  const started = triggerEvents.find((event) => event.type === "session.compaction.started")
  check(started !== undefined, "no compaction started after the threshold input")
  const startedData = started.data as { readonly reason: string; readonly inputID?: string }
  check(startedData.reason === "manual" && startedData.inputID === after[0], `the compaction started as ${JSON.stringify(startedData)}, not as the plugin request ${after[0]}`)
  check(triggerEvents.some((event) => event.type === "session.compaction.ended"), "the plugin compaction did not end")
  const requests = await host.contexts(session, "summaryRequests", host.env.work, "generate")
  check(requests.some((request) => request.messages.at(-1)?.tail.endsWith(PROACTIVE) === true), "the compaction was not summarized with the plugin's threshold instructions")
}
