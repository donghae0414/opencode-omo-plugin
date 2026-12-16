import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check, type QaHost, type Session } from "../lib/e2e-host.ts"
import { bigFixture } from "./e68.ts"

/** 창 128,000(출력 8,000)이다. 결정적 축소의 상한은 임계(0.6, 76,800 토큰)이다. 열여섯 턴의 read가 그 상한을 넘는다. opencode 자동 압축은 끈다. */
export const E74_CONFIG = { compaction: { auto: false }, providers: { openai: { models: { "gpt-6-luna": { limit: { context: 128_000, output: 8_000 } } } } } }
/** 같은 대화를 실제 창(1,050,000)에서 돌린다. 축소가 걸리지 않는다. */
export const E75_CONFIG = { compaction: { auto: false } }
/** 창 32,000(출력 4,000)이다. 비상 가지치기는 보낼 메시지 추정이 출력 예비를 뺀 창의 95%를 넘을 때 건다. */
export const E76_CONFIG = { compaction: { auto: false }, providers: { openai: { models: { "gpt-6-luna": { limit: { context: 32_000, output: 4_000 } } } } } }
const TURNS = 16

/** 입구 상한 아래(약 6,500 토큰)인 read 하나 크기의 파일이다. 두 설정에서 모델이 받는 내용이 같다. */
async function mediumFixture(directory: string, name: string): Promise<string> {
  const path = join(directory, name)
  await writeFile(path, Array.from({ length: 380 }, (_, line) => `${name} line ${line} carries filler text that sizes this read.\n`).join(""))
  return path
}

/**
 * 같은 대화를 돌리고 응답마다 input, cache read, cache write 토큰을 남긴다. 한 턴 안에서 read를 하나씩 이어 한다. 턴 사이에는 플러그인의
 * 입력 때 압축 시점이 있으므로, 축소(턴 안에서 커지는 문맥의 장치)를 보려면 한 턴이어야 한다.
 */
async function readConversation(host: QaHost, session: Session) {
  const paths = []
  for (let turn = 1; turn <= TURNS; turn++) paths.push(await mediumFixture(host.env.work, `e74-${turn}.txt`))
  await host.prompt(session, `Call read on each of these files one at a time, waiting for each result before the next call, with no offset or limit: ${paths.map((path) => `"${path}"`).join(", ")}. After the last result, reply exactly DONE.`)
  const { data } = await host.client.message.list({ sessionID: session.sessionID, order: "asc", limit: 200 }, host.options)
  const steps = data.flatMap((message) => message.type === "assistant" && message.tokens
    ? [{ input: message.tokens.input, cacheRead: message.tokens.cache.read, cacheWrite: message.tokens.cache.write }]
    : [])
  host.observations.steps = steps
  host.observations.totals = steps.reduce((total, step) => ({
    input: total.input + step.input, cacheRead: total.cacheRead + step.cacheRead, cacheWrite: total.cacheWrite + step.cacheWrite,
  }), { input: 0, cacheRead: 0, cacheWrite: 0 })
  return steps
}

// E74는 결정적 축소(오너 결정 Q8 b)가 오래된 도구 결과를 주 요청에서 지우는지와, 축소한 앞부분이 고정되어 prompt cache를 다시 쓰는지 본다.
export async function e74(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const session = await host.createSession()
  const steps = await readConversation(host, session)
  const requests = await host.contexts(session, "primary")
  const cleared = requests.findIndex((request) => request.messages.some((message) => message.results.some((result) => result.blocks.some((block) => block === "[tool result cleared]"))))
  host.observations.firstClearedRequest = cleared
  check(cleared > 0, "no main request had its old tool results cleared")
  // 축소가 걸린 뒤의 요청도 cache를 다시 쓴다(축소한 앞부분이 요청 사이에 바뀌지 않는다).
  check(steps.slice(cleared + 1).some((step) => step.cacheRead > 0), "no request after the reduction read from the prompt cache")
}

// E75는 E74와 같은 대화의 비교 기준이다. 축소가 걸리지 않는 창에서 같은 토큰 기록을 남긴다.
export async function e75(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const session = await host.createSession()
  await readConversation(host, session)
  const requests = await host.contexts(session, "primary")
  check(!JSON.stringify(requests).includes("[tool result cleared]"), "the baseline run reduced its context")
}

// E76은 비상 가지치기(오너 결정 Q8 c)를 본다. 입구 상한은 32,000 창에서도 최소 8,192 토큰이다. 한 턴 안의 큰 read 다섯 개는 축소가 지킬
// 수 없는 최근 꼬리만으로 창의 95%를 넘긴다. 그러면 결과를 줄이고 비상 압축을 요청한다.
export async function e76(host: QaHost) {
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")
  const session = await host.createSession()
  const paths = await Promise.all(["e76-a.txt", "e76-b.txt", "e76-c.txt", "e76-d.txt", "e76-e.txt"].map((name) => bigFixture(host.env.work, name)))
  await host.prompt(session, `Call read on each of these files one at a time, waiting for each result before the next call, with no offset or limit: ${paths.map((path) => `"${path}"`).join(", ")}. After the last result, reply exactly DONE.`)
  await host.idle(session)
  const log = await readFile(host.env.serverLog, "utf8")
  check(log.includes(`compaction emergency_prune {"sessionID":"${session.sessionID}"`), "the emergency prune did not engage")
  const requests = await host.contexts(session, "primary")
  check(requests.some((request) => request.messages.some((message) => message.results.some((result) => result.blocks.some((block) => block.includes("<truncated:"))))),
    "no main request carried a truncated tool result")
  const generates = await host.contexts(session, "generates", host.env.work, "generate")
  check(generates.some((request) => request.messages.at(-1)?.tail.includes("EMERGENCY: hard context limit reached.") === true),
    "the emergency handoff did not compact with the emergency instructions")
}
