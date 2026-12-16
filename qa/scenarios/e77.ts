import { extractTaskIntent } from "../../src/compaction/task-intent.ts"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, type QaHost } from "../lib/e2e-host.ts"
import { E68_CONFIG, bigFixture, latestCompaction } from "./e68.ts"

export const E77_CONFIG = E68_CONFIG
const MARKER = "TAGLESS-7731"
// 요약 프롬프트는 `<summary>` 블록을 요구한다. 이 지시문은 그 블록 없이 답하게 한다(모델이 대화를 이어 답한 QA E68의 응답과 같은 모양).
const INSTRUCTIONS = `For this one reply, use no XML tags at all: write the summary as plain Markdown without any <task-intent> or <summary> block, and start it with the line ${MARKER}.`

/** OpenAI Responses SSE 본문의 출력 텍스트이다. `response.output_text.done`이 있으면 그 텍스트, 없으면 delta를 이은 것이다. */
function sseOutputText(body: string): string {
  const events = body.split("\n").flatMap((line) => {
    if (!line.startsWith("data:")) return []
    try {
      return [JSON.parse(line.slice("data:".length)) as { readonly type?: string; readonly delta?: string; readonly text?: string }]
    } catch {
      return []
    }
  })
  const done = events.filter((event) => event.type === "response.output_text.done").map((event) => event.text ?? "")
  return done.length > 0 ? done.join("") : events.filter((event) => event.type === "response.output_text.delta").map((event) => event.delta ?? "").join("")
}

// E77은 `<summary>` 블록이 없는 요약 응답을 senpi처럼 그대로 요약으로 저장하는지 실제 압축으로 본다(senpi task-intent.ts:26-32,
// speculative.ts:471-475). 프로브가 공급자 응답 본문의 원문을 남기므로 저장된 요약과 원문을 비교할 수 있다.
export async function e77(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const feed = await host.events()
  const session = await host.createSession()
  await host.prompt(session, "Please remember the codeword ALPHA-4410 for later. Just acknowledge it briefly; no tools needed.")
  for (const name of ["e77-a.txt", "e77-b.txt", "e77-c.txt"]) {
    const path = await bigFixture(host.env.work, name)
    await host.prompt(session, `Please read the file "${path}" once (no offset or limit) and tell me in one short sentence what its lines look like.`)
  }

  // when: 블록 없이 답하라는 지시문을 준 `/compact`. 나뉜 턴이면 요청이 둘이고 지시문은 앞 기록 요청에만 붙는다(E70과 같다)
  const cursor = feed.events.length
  await host.command(session, INSTRUCTIONS, "compact")
  const done = await feed.wait(["session.compaction.ended", "session.compaction.failed"], { after: cursor, match: sessionEvent(session.sessionID) })
  check(done.type === "session.compaction.ended", `the compaction failed: ${JSON.stringify(done.data)}`)
  await host.idle(session)

  // then: 요약 부분마다 요청이 하나이고(다시 요청하지 않음), 지시문을 받은 요청의 응답에는 `<summary>` 블록이 없다
  const generates = await host.contexts(session, "generates", host.env.work, "generate")
  const result = await host.client.rpc.call({ rpcID: "qa-tool-probe", method: "generateReplies", location: { directory: host.env.work }, input: {} }, host.options)
  const bodies = (result.output as { readonly replies: readonly string[] }).replies
  const replies = bodies.map(sseOutputText)
  host.observations.replies = replies
  host.observations.replyBodyTails = bodies.map((body) => body.slice(-3000))
  check(generates.length >= 1 && generates.length <= 2 && replies.length === generates.length,
    `expected one summary request per summary part and one reply each, saw ${generates.length} and ${replies.length}`)
  const instructed = generates.findIndex((request) => request.messages.at(-1)!.tail.includes(MARKER))
  check(instructed === 0, `expected the /compact instructions on the first summary request, saw index ${instructed}`)
  const reply = replies[0]!
  check(reply.trim().length > 0, "the summary reply body had no output text")
  check(!reply.includes("<summary>"), "the model still wrote a <summary> block, so this run did not reach the tagless path")

  // then: 저장된 요약은 그 응답(task-intent 블록을 뺀 나머지)이고, 나뉜 턴이면 senpi 코어처럼 턴 앞부분 요약을 뒤에 붙인 것이다.
  // opencode 자체 요약이 아니다
  const { compaction } = await latestCompaction(host, session, "afterCommand")
  host.observations.storedSummary = compaction.summary ?? null
  const [history, prefix] = replies.map((text) => extractTaskIntent(text).summaryText)
  const expected = prefix === undefined ? history : `${history}\n\n---\n\n**Turn Context (split turn):**\n\n${prefix}`
  check(compaction.summary === expected, "the stored summary is not the tagless reply")
  check((compaction.summary ?? "").includes(MARKER), "the stored summary does not carry the marker the reply started with")
}
