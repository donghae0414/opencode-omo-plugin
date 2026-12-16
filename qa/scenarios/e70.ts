import { sessionEvent } from "../lib/e2e-events.ts"
import { check, type QaHost } from "../lib/e2e-host.ts"
import { E68_CONFIG, bigFixture, compactAndWait, latestCompaction } from "./e68.ts"

export const E70_CONFIG = E68_CONFIG
const INSTRUCTIONS = "Keep the marker ZULU-5521 verbatim in the summary."

// E70은 플러그인 `/compact <지시문>`(오너 결정 Q5)을 서버 명령으로 본다. 지시문은 다음 압축 하나에만 붙는다.
export async function e70(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  const session = await host.createSession()
  const readOnce = async (name: string) => {
    const path = await bigFixture(host.env.work, name)
    await host.prompt(session, `Please read the file "${path}" once (no offset or limit) and tell me in one short sentence what its lines look like.`)
  }
  await host.prompt(session, "Please remember the codeword ALPHA-4410 for later. Just acknowledge it briefly; no tools needed.")
  for (const name of ["e70-a.txt", "e70-b.txt", "e70-c.txt"]) await readOnce(name)

  // when: 지시문을 준 `/compact`
  const cursor = feed.events.length
  await host.command(session, INSTRUCTIONS, "compact")
  await feed.wait("session.compaction.ended", { after: cursor, match: sessionEvent(session.sessionID) })
  await host.idle(session)

  // then: 요약 프롬프트 끝에 지시문이 있고 요약이 그것을 따른다
  const first = await latestCompaction(host, session, "afterCommand")
  host.observations.commandCompaction = { summary: first.compaction.summary, metadata: first.compaction.metadata }
  const generates = await host.contexts(session, "generatesAfterCommand", host.env.work, "generate")
  // 나뉜 턴이면 요청이 둘이고 지시문은 그중 하나(앞 기록 요청)에만 붙는다(senpi 코어)
  const withInstructions = generates.filter((request) => request.messages.at(-1)!.tail.endsWith(`<custom-instructions>\n${INSTRUCTIONS}\n</custom-instructions>`))
  check(generates.length >= 1 && generates.length <= 2 && withInstructions.length === 1, `expected the /compact instructions on one of ${generates.length} summary requests, saw ${withInstructions.length}`)
  check((first.compaction.summary ?? "").includes("ZULU-5521"), "the summary did not follow the /compact instructions")

  // when: 다음 압축은 지시문 없이
  for (const name of ["e70-d.txt", "e70-e.txt", "e70-f.txt"]) await readOnce(name)
  await compactAndWait(host, session)

  // then: 지시문은 한 번 쓰고 지워졌다
  const after = await host.contexts(session, "generatesAfterPlain", host.env.work, "generate")
  const next = after.slice(generates.length)
  check(next.length >= 1 && next.every((request) => !request.messages.at(-1)!.tail.includes("<custom-instructions>")), "the /compact instructions leaked into the next compaction")
}
