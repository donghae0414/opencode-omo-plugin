import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { sessionEvent } from "../lib/e2e-events.ts"
import { check, type QaHost, type Session } from "../lib/e2e-host.ts"

/** senpi 요약 템플릿의 일곱 절 제목이다(builtin/compaction/prompts.ts:46-84). */
export const SENPI_HEADINGS = [
  "## 1. User Requests (Verbatim)", "## 2. Final Goal", "## 3. Constraints & Preferences (Verbatim Only)", "## 4. Work Completed",
  "## 5. Active Working Context", "## 6. Remaining Tasks", "## 7. Exact Next Steps",
]
export const DEFAULT_PROMPT_HEAD = "[USER]\n[INTERNAL COMPACTION INSTRUCTION: NOT CONVERSATION HISTORY]"
/** 꼬리가 턴 중간에서 시작하는 첫 압축의 턴 앞부분 변형이다. 이 변형은 1, 2, 3, 5절만 낸다(builtin/compaction/prompts.ts:187-214). */
export const TURN_PREFIX_PROMPT_HEAD = "[USER]\n[INTERNAL TURN-PREFIX SUMMARY INSTRUCTION: NOT CONVERSATION HISTORY]"
const TURN_PREFIX_HEADINGS = [SENPI_HEADINGS[0]!, SENPI_HEADINGS[1]!, SENPI_HEADINGS[2]!, SENPI_HEADINGS[4]!]
export const UPDATE_PROMPT_HEAD = "[USER]\n<previous-summary>"

/**
 * gpt-6-luna의 실제 창(1,050,000)에서는 남길 꼬리가 52,500 토큰이다. 작은 QA 대화로 senpi 꼬리 규칙을 보려고 창을 200,000으로
 * 덮어쓴다(남길 꼬리 20,000, 입구 상한 10,000, 자동 임계 140,000).
 */
export const E68_CONFIG = { providers: { openai: { models: { "gpt-6-luna": { limit: { context: 200_000, output: 32_000 } } } } } }

/** read 한 번이 약 12k 토큰(입구 상한 뒤 10k 아래)이 되는 파일을 만든다. opencode read는 한 번에 50 KB까지 돌려준다. */
export async function bigFixture(directory: string, name: string): Promise<string> {
  const path = join(directory, name)
  await writeFile(path, Array.from({ length: 700 }, (_, line) => `${name} line ${line} carries filler text that sizes this read.\n`).join(""))
  return path
}

/** 세션의 마지막 압축 메시지(완료)이다. */
export async function latestCompaction(host: QaHost, session: Session, label: string) {
  const { data: list } = await host.client.message.list({ sessionID: session.sessionID, order: "asc", limit: 200 }, host.options)
  host.transcripts[label] = list
  const compaction = list.findLast((message) => message.type === "compaction" && message.status === "completed")
  check(compaction !== undefined && compaction.type === "compaction", `${label}: no completed compaction`)
  return { compaction: compaction as typeof compaction & { readonly summary?: string; readonly metadata?: Record<string, unknown> }, list }
}

/** `session.compact`를 부르고 그 압축이 끝날 때까지 기다린다. 실패하면 실패 사건의 내용으로 멈춘다. */
export async function compactAndWait(host: QaHost, session: Session) {
  const feed = await host.events()
  const cursor = feed.events.length
  await host.client.session.compact({ sessionID: session.sessionID }, host.options)
  const done = await feed.wait(["session.compaction.ended", "session.compaction.failed"], { after: cursor, match: sessionEvent(session.sessionID) })
  check(done.type === "session.compaction.ended", `the compaction failed: ${JSON.stringify(done.data)}`)
  await host.idle(session)
  return done
}

// E68은 플러그인 요약(QA 1)과 두 번째 압축의 갱신 프롬프트·task-intent 연속성(QA 2)을 실제 압축으로 본다.
export async function e68(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  await host.events()
  const session = await host.createSession()
  const readOnce = async (name: string) => {
    const path = await bigFixture(host.env.work, name)
    await host.prompt(session, `Please read the file "${path}" once (no offset or limit) and tell me in one short sentence what its lines look like.`)
  }

  // 턴마다 "정확히 OK만 답하라"를 주면 모델이 요약 프롬프트 대신 그 패턴을 이어 답하기도 한다(실측). 그래서 보통의 요청으로 대화한다.
  await host.prompt(session, "Please remember the codeword ALPHA-4410 for later. Just acknowledge it briefly; no tools needed.")
  for (const name of ["e68-a.txt", "e68-b.txt", "e68-c.txt"]) await readOnce(name)
  await host.prompt(session, "Please also remember the second codeword BRAVO-2290. Just acknowledge it briefly; no tools needed.")
  // then(QA 8): 창 200,000의 입구 상한(10,000 토큰)을 넘는 read 결과는 앞·뒤 발춌로 저장된다
  const stored = JSON.stringify(await host.transcript(session, "beforeFirst"))
  check((stored.match(/\[tool result projected: kept \d+ of ~\d+ tokens\]/g) ?? []).length === 3, "the three oversized read results were not projected at admission")

  // when: 첫 압축
  await compactAndWait(host, session)
  const first = await latestCompaction(host, session, "afterFirst")
  const summary = first.compaction.summary ?? ""
  const taskIntent = first.compaction.metadata?.["taskIntent"]
  host.observations.firstCompaction = { summary, metadata: first.compaction.metadata, tokens: (first.compaction as { tokens?: unknown }).tokens ?? null }
  // then: 요약은 플러그인의 `session.generate`가 만들었다. 꼬리가 턴 중간에서 시작하면 senpi 코어처럼 요청이 둘(앞 기록은 기본 프롬프트,
  // 턴 앞부분은 턴 앞부분 프롬프트)이고, 아니면 기본 프롬프트 하나이다. OpenAI 모델이라 도구 정의가 없다.
  const generates = await host.contexts(session, "generatesAfterFirst", host.env.work, "generate")
  const compactions = await host.contexts(session, "compactionsAfterFirst", host.env.work, "compaction")
  const heads = generates.map((request) => request.messages.at(-1)?.head ?? "")
  host.observations.firstRequests = heads.map((head) => head.slice(0, 80))
  const variants = heads.map((head) => head.startsWith(TURN_PREFIX_PROMPT_HEAD) ? "turn_prefix" : head.startsWith(DEFAULT_PROMPT_HEAD) ? "default" : "other")
  check(compactions.length === 1 && ["default", "turn_prefix", "default,turn_prefix"].includes(variants.join(",")),
    `expected one compaction hook and senpi summary requests, saw ${compactions.length} and ${variants.join(",")}`)
  check(generates.every((request) => request.tools.length === 0), "a summary request still carries tool definitions")
  // then: 저장된 요약은 senpi 절을 갖고, task-intent는 요약이 아니라 metadata에 있다
  const historySummarized = variants[0] === "default"
  check((historySummarized ? SENPI_HEADINGS : TURN_PREFIX_HEADINGS).every((heading) => summary.includes(heading)), "the stored summary does not carry the senpi sections")
  if (variants.includes("turn_prefix")) check(summary.includes("\n\n---\n\n**Turn Context (split turn):**\n\n"), "the split-turn summary does not join the two summaries as senpi core does")
  check(!summary.trimStart().startsWith("<task-intent>") && !summary.trimStart().startsWith("<summary>"), "the stored summary still carries the response wrapper blocks")
  // senpi 턴 앞부분 프롬프트에는 task-intent 지시가 없다(prompts.ts:236-243). 기본 프롬프트 요청이 있었으면 task-intent가 있다.
  if (historySummarized) check(typeof taskIntent === "string" && taskIntent.length > 0, "the compaction metadata has no task-intent")
  check(typeof first.compaction.metadata?.["keepID"] === "string", "the compaction metadata has no keepID")
  // then: 요청들이 요약한 메시지를 합치면 압축 요청 메시지 중 keepID 앞까지이다
  const keepIndex = compactions[0]!.messages.findIndex((message) => (message as { id?: string }).id === first.compaction.metadata?.["keepID"])
  const summarized = generates.reduce((total, request) => total + request.messages.length - 1, 0)
  check(keepIndex > 0, "keepID is not one of the compaction request's messages")
  check(summarized === keepIndex, `the summary requests have ${summarized} history messages, but keepID is at ${keepIndex}`)

  // when: 다음 턴 뒤 두 번째 압축
  for (const name of ["e68-d.txt", "e68-e.txt", "e68-f.txt"]) await readOnce(name)
  await host.prompt(session, "Please also remember the third codeword CHARLIE-8812. Just acknowledge it briefly; no tools needed.")
  await compactAndWait(host, session)
  const second = await latestCompaction(host, session, "afterSecond")
  host.observations.secondCompaction = { summary: second.compaction.summary, metadata: second.compaction.metadata }
  const updates = (await host.contexts(session, "generatesAfterSecond", host.env.work, "generate")).slice(generates.length)
  const update = updates.find((request) => request.messages.at(-1)?.head.startsWith(UPDATE_PROMPT_HEAD))
  host.observations.secondRequests = updates.map((request) => request.messages.at(-1)?.head.slice(0, 80))
  if (update === undefined) {
    // then: checkpoint와 나뉜 턴 사이에 기록이 없으면 senpi 코어처럼 이전 요약을 그대로 두고 턴 앞부분만 요약한다
    check(updates.length === 1 && (second.compaction.summary ?? "").startsWith(`${summary}\n\n---\n\n**Turn Context (split turn):**`),
      "the second compaction neither updated the previous summary nor kept it before the turn context")
  } else {
    const prompt = update.messages.at(-1)!
    // then: 갱신 프롬프트에 첫 task-intent가 바꿀 수 없는 기준으로 있다. 첫 압축에 task-intent가 없었으면 이 갱신이 얻는다
    if (typeof taskIntent === "string")
      check(prompt.tail.includes(`<task-intent>\n${taskIntent}`) && prompt.tail.includes("Immutable provenance of the original task."),
        "the update prompt does not carry the first task-intent as its anchor")
    else check(typeof second.compaction.metadata?.["taskIntent"] === "string", "the update compaction did not acquire the task-intent")
  }
  check(SENPI_HEADINGS.every((heading) => (second.compaction.summary ?? "").includes(heading)), "the second summary does not carry the seven senpi sections")

  // then: 압축 두 번 뒤에도 모델은 세 코드워드를 안다
  await host.prompt(session, "List every codeword from this conversation, separated by spaces. Call no tools.")
  const messages = await host.transcript(session, "recall")
  const reply = messages.flatMap((message) => message.type === "assistant" ? message.content.flatMap((part) => part.type === "text" ? [part.text] : []) : []).join("\n")
  host.observations.recall = reply
  check(["ALPHA-4410", "BRAVO-2290", "CHARLIE-8812"].every((word) => reply.includes(word)), "the model lost a codeword across the two compactions")
}
