import { sessionEvent } from "../lib/e2e-events.ts"
import { check, type QaHost, type Session } from "../lib/e2e-host.ts"
import { latestCompaction } from "./e68.ts"

/**
 * 창 64,000(출력 4,000)으로 덮어쓴다. omo 원본 임계는 0.55(35,200 토큰), 한계 직전 밸브는 사용량 + 입력 + 예비 16,384가 창에 닿을 때이다.
 * opencode 자체 자동 압축은 끈다. 이 시나리오는 플러그인의 자동 시점만 본다(오너 결정 Q4: opencode 자동 압축은 뒤의 안전망).
 */
export const E69_CONFIG = {
  compaction: { auto: false },
  providers: { openai: { models: { "gpt-6-luna": { limit: { context: 64_000, output: 4_000 } } } } },
}
const THRESHOLD = 35_200
/** 자동 시점마다 senpi가 요약 프롬프트에 붙이는 지시문이다(builtin/compaction/index.ts:106, idle.ts:6). 어느 경로가 압축을 요청했는지 보여 준다. */
const PROACTIVE = "<custom-instructions>\nProactively compact before the next agent turn.\n</custom-instructions>"
const IDLE = "<custom-instructions>\nProactively compact at idle before the next agent turn, while the user is not waiting.\n</custom-instructions>"

/** 마지막 assistant 응답의 프롬프트 사용량이다(opencode `promptTokens`: input + cache.read + cache.write). */
async function usage(host: QaHost, session: Session): Promise<number> {
  const { data } = await host.client.message.list({ sessionID: session.sessionID, order: "asc", limit: 200 }, host.options)
  const last = data.findLast((message) => message.type === "assistant" && message.tokens !== undefined)
  check(last?.type === "assistant" && last.tokens, "no measured assistant response")
  return last.tokens.input + last.tokens.cache.read + last.tokens.cache.write
}

/** `chars`자 정도의 평범한 영어 문장이다. senpi 추정으로 4자에 1토큰이다. */
const filler = (marker: string, chars: number) => `${marker} `.padEnd(chars, "filler words for sizing this message ")

// E69는 입력 때 임계를 넘는 압축(그 입력의 모델 호출보다 먼저 돈다)과 남길 꼬리(QA 3), idle 압축(QA 4)을 본다.
export async function e69(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  // 나뉜 턴의 압축은 요청이 둘이고 지시문은 앞 기록 요청에 붙는다(senpi 코어). 그래서 세션의 요약 요청 중 하나가 그 지시문으로 끝나는지 본다.
  const requestedWith = async (session: Session, label: string, instructions: string) =>
    (await host.contexts(session, label, host.env.work, "generate")).some((request) => request.messages.at(-1)?.tail.endsWith(instructions) === true)

  // given: 임계 아래의 세션
  const input = await host.createSession()
  await host.prompt(input, "Remember the codeword ALPHA-4410. Reply with exactly OK and call no tools.")
  await host.prompt(input, `${filler("Background notes.", 40_000)}\nReply with exactly OK and call no tools.`)
  const before = await usage(host, input)
  host.observations.usageBeforeTrigger = before
  check(before < THRESHOLD, `the session is already over the threshold (${before})`)
  const historyBefore = (await host.client.message.list({ sessionID: input.sessionID, order: "asc", limit: 200 }, host.options)).data
  const lastAssistant = historyBefore.findLast((message) => message.type === "assistant")!

  // when: 사용량 + 새 입력이 임계를 넘는 입력
  const cursor = feed.events.length
  await host.prompt(input, `${filler("More notes. Remember the codeword BRAVO-2290.", (THRESHOLD - before + 3_000) * 4)}\nReply with exactly OK and call no tools.`)
  const events = feed.events.slice(cursor).filter(sessionEvent(input.sessionID))
  host.observations.inputTriggerEvents = events.map((event) => ({ type: event.type, created: (event as { created?: number }).created }))
  const startedAt = events.findIndex((event) => event.type === "session.compaction.started")
  const endedAt = events.findIndex((event) => event.type === "session.compaction.ended")
  const stepAt = events.findIndex((event) => event.type === "session.step.started")
  // then: 압축이 그 입력의 첫 모델 호출보다 먼저 시작하고 끝났다
  check(startedAt >= 0 && endedAt > startedAt && stepAt > endedAt, "the input-time compaction did not finish before the input's model call")
  check(await requestedWith(input, "inputSummaryRequest", PROACTIVE), "the compaction was not requested by the plugin's threshold trigger")
  const { compaction, list } = await latestCompaction(host, input, "inputTrigger")
  host.observations.inputCompaction = { summary: compaction.summary, metadata: compaction.metadata }
  // then(QA 3): 요약할 메시지가 꼬리 예산 안에 다 들어가므로 자동 압축은 senpi처럼 마지막 턴을 나눈다. 꼬리는 마지막 응답부터이다
  check(compaction.metadata?.["keepID"] === lastAssistant.id, "the kept tail does not start at the last response before the input")
  const userAfter = list.findIndex((message) => message.type === "user" && message.text.startsWith("More notes."))
  check(userAfter > list.indexOf(compaction), "the compaction was not placed before the input that triggered it")

  // given: 첫 입력만으로 임계를 넘는 새 세션(사용량이 아직 없어 입력 때는 압축하지 않는다)
  const idle = await host.createSession()
  const idleCursor = feed.events.length
  // 이 filler는 실제 토크나이저로 1자에 약 0.21토큰이다(실측: 156,800자가 33,570토큰). 그래서 senpi 추정(4자에 1토큰)보다 넉넉히 크게 한다.
  await host.prompt(idle, `${filler("Long report. Remember the codeword CHARLIE-8812.", (THRESHOLD + 14_000) * 4)}\nReply with exactly OK and call no tools.`)

  // when: 그 턴이 끝나 idle이 되면
  await feed.wait("session.compaction.ended", { after: idleCursor, match: sessionEvent(idle.sessionID) })
  await host.idle(idle)
  const idleEvents = feed.events.slice(idleCursor).filter(sessionEvent(idle.sessionID)).map((event) => event.type)
  host.observations.idleEvents = idleEvents

  // then: 새 입력 없이 압축이 돌았고, 그 요약은 플러그인이 썼다
  const lastStep = idleEvents.lastIndexOf("session.step.ended")
  // 플러그인은 실행이 끝난 뒤(`session.execution.succeeded`) 압축을 요청한다. 그래서 압축은 마지막 모델 호출 뒤에 있고 그 뒤에 모델 호출이 없다.
  const idleStartedAt = idleEvents.indexOf("session.compaction.started")
  check(idleStartedAt > lastStep && idleEvents.indexOf("session.execution.succeeded", lastStep) < idleStartedAt && !idleEvents.slice(idleStartedAt).includes("session.step.started"),
    "the idle compaction did not start after the turn ended without new input")
  check(await requestedWith(idle, "idleSummaryRequest", IDLE), "the compaction was not requested by the plugin's idle trigger")
  const idleCompaction = await latestCompaction(host, idle, "idleTrigger")
  check(typeof idleCompaction.compaction.metadata?.["keepID"] === "string", "the idle compaction was not summarized by the plugin")
}
