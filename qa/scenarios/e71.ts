import { sessionEvent } from "../lib/e2e-events.ts"
import { check, isRecord, type QaHost } from "../lib/e2e-host.ts"
import { compactAndWait, latestCompaction } from "./e68.ts"

/**
 * 창 80,000(출력 4,000)이다. 남길 꼬리는 20,000, omo 원본 임계는 48,000, opencode 자동 압축 상한은 80,000 - 16,000 = 64,000이다.
 * opencode 자동 압축은 켠다.
 * 이 시나리오는 플러그인 요약이 실패해도 opencode 요약으로 압축이 끝나는지와 회로 차단(오너 결정 Q6)을 본다.
 */
export const E71_CONFIG = { providers: { openai: { models: { "gpt-6-luna": { limit: { context: 80_000, output: 4_000 } } } } } }
const OPENCODE_CEILING = 64_000
const SENPI_HEADING = "## 1. User Requests (Verbatim)"

const filler = (marker: string, chars: number) => `${marker} `.padEnd(chars, "filler words for sizing this message ")

async function generateAttempts(host: QaHost, fail?: boolean): Promise<number> {
  const { output } = await host.client.rpc.call({
    rpcID: "qa-tool-probe", method: "generateFailure", location: { directory: host.env.work }, input: fail === undefined ? {} : { fail },
  }, host.options)
  check(isRecord(output) && typeof output.attempts === "number", "invalid generate failure probe response")
  return output.attempts
}

// E71은 플러그인 요약 실패(공급자 400)에서 opencode 요약으로 넘어가기, 실패 세 번의 회로 차단, 차단 중 자동 압축 건너뛰기를 본다.
export async function e71(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  const session = await host.createSession()
  await generateAttempts(host, true)

  // when: 요약 요청이 실패하는 수동 압축 세 번
  for (const round of [1, 2, 3]) {
    const attempts = await generateAttempts(host)
    await host.prompt(session, `Round ${round}. Reply with exactly OK and call no tools.`)
    await host.prompt(session, `${filler(`Round ${round} notes.`, 21_000 * 4)}\nReply with exactly OK and call no tools.`)
    await compactAndWait(host, session)
    const { compaction } = await latestCompaction(host, session, `round${round}`)
    host.observations[`round${round}`] = { attempts: (await generateAttempts(host)) - attempts, summaryHead: (compaction.summary ?? "").slice(0, 200) }
    // then: 플러그인은 요약을 시도했고, 실패하자 opencode가 자기 템플릿으로 요약했다
    check((await generateAttempts(host)) > attempts, `round ${round}: the plugin did not try to summarize`)
    check(!(compaction.summary ?? "").includes(SENPI_HEADING) && (compaction.summary ?? "").length > 0, `round ${round}: the compaction did not fall back to the opencode summary`)
  }

  // when: 차단 중에 opencode 상한을 넘는 입력(opencode 자동 압축이 돈다)
  // 방금 압축한 세션에는 측정한 응답이 없어 opencode는 문맥 전체를 텍스트로 추정한다(`core/src/session/compaction.ts:1207-1211`).
  // 그래서 입력 하나가 상한을 널널히 넘게 한다.
  const attempts = await generateAttempts(host)
  const cursor = feed.events.length
  await host.prompt(session, `${filler("Final notes.", (OPENCODE_CEILING + 8_000) * 4)}\nReply with exactly OK and call no tools.`)
  const compacted = feed.events.slice(cursor).filter(sessionEvent(session.sessionID))
  host.observations.trippedEvents = compacted.map((event) => ({ type: event.type, data: event.type === "session.compaction.started" ? event.data : undefined }))

  // then: 자동 압축은 opencode 요약으로 돌았고 플러그인은 요약을 시도하지 않았다(자기 자동 시점도 부르지 않았다)
  const started = compacted.filter((event) => event.type === "session.compaction.started")
  // 플러그인이 자기 자동 시점으로 요청한 압축은 `session.compact`라서 이유가 manual이다. 차단 중에는 opencode의 auto 하나만 있어야 한다.
  check(started.length === 1 && isRecord(started[0]!.data) && started[0]!.data.reason === "auto",
    "the only compaction while the breaker was open was not opencode's automatic one")
  check((await generateAttempts(host)) === attempts, "the plugin tried to summarize an automatic compaction while the breaker was open")
}
