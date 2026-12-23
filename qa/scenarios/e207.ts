import { existsSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { GATE_ARMED, GATE_ENTERED } from "../idle-gate/index.ts"
import { check } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { kinds, ON_CONTINUE_STATUS, startPlan } from "./e144.ts"
import { skipReasons } from "./e156.ts"

// E207~E209는 ulw-loop 계속 진행의 세대 검사(omo dev `317a82c6de`, 이슈 #50)를 실제 opencode serve에서 본다. QA 전용 플러그인
// `qa/idle-gate/`가 실제 플러그인을 켜고, ulw-loop idle 처리기의 첫 `await`(세션 읽기)를 게이트 파일이 지워질 때까지 멈춘다. 그 사이에
// 사용자 프롬프트(E207)나 중단(E208)을 보낸다. E209는 아무것도 보내지 않는 대조군이다. 판정은 세션 기록의 synthetic 메시지
// (`metadata.kind`)와 서버 로그의 건너뜀 이유 `stale-epoch`이다.

const MARKER = "omo-senpi ulw-loop continuation skipped "
const ENTERED_DEADLINE_MS = 180_000

/** 게이트를 걸고 첫 턴을 보낸다. ulw-loop idle 처리기가 게이트에 들어오면 돌아온다. */
async function holdIdle(host: QaHost, session: Session, word: string) {
  writeFileSync(join(session.directory, GATE_ARMED), "")
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: `Reply with the single word ${word} and use no tools. ${ON_CONTINUE_STATUS}` }, host.options)
  const entered = await until(async () => existsSync(join(session.directory, GATE_ENTERED)) ? true : undefined,
    ENTERED_DEADLINE_MS, host.options.signal)
  check(entered === true, "the ulw-loop idle handler did not reach the QA gate")
}

const release = (session: Session) => rmSync(join(session.directory, GATE_ARMED), { force: true })
const staleEpochs = async (host: QaHost, label: string) =>
  (await skipReasons(host, label, MARKER)).filter((item) => item.reason === "stale-epoch").length

async function prepare(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await startPlan(host, session.sessionID)
  return session
}

// E207: ulw-loop idle 처리기가 세션을 읽는 동안 사용자 프롬프트가 온다. 그 idle의 계속 진행은 버린다(`stale-epoch`). 그래서 사용자
// 프롬프트와 그에 대한 답 사이에 ulw-loop 계속 진행이 없다.
export async function e207(host: QaHost) {
  const session = await prepare(host)
  await holdIdle(host, session, "E207-FIRST")
  await host.client.session.prompt({ sessionID: session.sessionID, text: "Reply with the single word E207-USER and use no tools." }, host.options)
  release(session)
  await host.idle(session)

  const { messages, list } = await kinds(host, session, "transcript")
  const userAt = messages.findIndex((message) => message.type === "user" && message.text.includes("E207-USER"))
  check(userAt >= 0, `the user prompt is not in the transcript: ${JSON.stringify(list)}`)
  const replyAt = messages.findIndex((message, index) => index > userAt && message.type === "assistant")
  const between = list.slice(userAt + 1, replyAt < 0 ? undefined : replyAt)
  host.observations.betweenUserAndReply = between
  check(!between.includes("ulw"), `a stale ulw-loop continuation arrived with the user prompt: ${JSON.stringify(list)}`)
  check(await staleEpochs(host, "skips") >= 1, "no stale-epoch skip was logged")
}

// E208: ulw-loop idle 처리기가 세션을 읽는 동안 사용자가 세션을 중단한다. 그 idle의 계속 진행은 버린다. 그래서 중단 뒤에 계속 진행도
// 새 턴도 없다.
export async function e208(host: QaHost) {
  const session = await prepare(host)
  const feed = await host.events()
  await holdIdle(host, session, "E208-FIRST")
  const cursor = feed.events.length
  await host.client.session.interrupt({ sessionID: session.sessionID }, host.options)
  const interrupted = await feed.wait("session.execution.interrupted", { after: cursor,
    match: (event) => (event.data as { readonly sessionID?: string }).sessionID === session.sessionID })
  host.observations.interrupted = interrupted.data
  const before = (await host.transcript(session, "beforeRelease")).length
  release(session)
  const settled = await until(async () => {
    if (await staleEpochs(host, "skipsWhileWaiting") >= 1) return "stale-epoch"
    const messages = await host.transcript(session, "whileWaiting")
    return messages.slice(before).some((message) => message.type === "synthetic") ? "synthetic" : undefined
  }, 60_000, host.options.signal)
  host.observations.settled = settled
  await host.idle(session)

  const { messages, list } = await kinds(host, session, "transcript")
  const after = list.slice(before)
  host.observations.afterInterrupt = after
  check(!after.includes("ulw"), `a ulw-loop continuation arrived after the interrupt: ${JSON.stringify(list)}`)
  check(!messages.slice(before).some((message) => message.type === "assistant"), `a new turn ran after the interrupt: ${JSON.stringify(list)}`)
  check(settled === "stale-epoch", `the held idle did not end with a stale-epoch skip: ${String(settled)}`)
}

// E209: 대조군이다. 게이트에서 기다린 idle 처리기 사이에 아무 입력도 없으면 계속 진행은 그대로 들어간다. 첫 턴은 assistant 메시지가
// 여러 개일 수 있고, 같은 idle에서 앞서 도는 훅(todo backstop)의 synthetic이 먼저 올 수 있다(실측: `[user, assistant, assistant, todo, ulw, ...]`).
// 그래서 첫 턴 뒤 다음 assistant 메시지 전까지의 묶음에 ulw-loop 계속 진행이 있는지 본다.
export async function e209(host: QaHost) {
  const session = await prepare(host)
  await holdIdle(host, session, "E209-FIRST")
  release(session)
  await host.idle(session)

  const { list } = await kinds(host, session, "transcript")
  const firstAt = list.indexOf("assistant")
  check(firstAt >= 0, `the first turn has no reply: ${JSON.stringify(list)}`)
  let batchAt = firstAt
  while (list[batchAt] === "assistant") batchAt += 1
  const nextReply = list.indexOf("assistant", batchAt)
  const batch = list.slice(batchAt, nextReply < 0 ? undefined : nextReply)
  host.observations.heldIdleBatch = batch
  check(batch.includes("ulw"), `the held idle did not continue right after the first turn: ${JSON.stringify(list)}`)
  check(await staleEpochs(host, "skips") === 0, "a stale-epoch skip was logged without any interleaving input")
}
