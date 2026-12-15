import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { SEED } from "./e44.ts"
import { dreamRuns, largeTurn, memoryPaths, waitForDream } from "./dream-support.ts"

// E52는 대기 입력이 있는 idle 세션에서 idle dream이 시작하지 않는지 실제 서버에서 확인한다(리뷰 M1, omo dream-trigger.ts `isIdleNow`의
// `!hasPendingMessages()`). `memory.dream.idle_minutes: 1`이다.
// 1. 미반영 양이 8192 바이트를 넘는 turn이 끝나면 타이머가 걸린다. 바로 `resume: false` synthetic 알림을 넣는다. opencode는 이 알림으로
//    세션을 깨우지 않고 inbox에 둔다(opencode `core/src/session/synthetic.ts:45`). 플러그인은 `session.inbox.enqueued` 이벤트로 이것을 본다.
// 2. idle 창(1분)이 지나도 dream이 없다. 그때 알림은 아직 inbox에 있고 세션은 idle이다.
// 3. 새 입력이 세션을 깨우면 opencode가 알림을 전달한다(`session.inbox.delivered`). 그 turn이 끝나고 1분 동안 입력이 없으면 origin idle의
//    dream run이 예약된다.
export const E52_OPTIONS = {
  memory: { reflection: { trigger: { step_count: 0 } }, dream: { idle_minutes: 1 } },
  categories: { quick: { model: "openai/gpt-6-luna" } },
}

const IDLE_MS = 60_000

type Time = { readonly busy?: number; readonly idle?: number }

async function sessionTime(host: QaHost, sessionID: string): Promise<Time> {
  const info = await host.env.request(`/api/session/${sessionID}`)
  return (info as { data?: { time?: Time } }).data?.time ?? {}
}

const busy = (time: Time) => time.busy !== undefined && (time.idle === undefined || time.busy > time.idle)

export async function e52(host: QaHost) {
  // given
  const paths = memoryPaths(host)
  const a = await host.createSession()
  await host.plugin()
  await host.prompt(a, SEED)
  const before = (await host.events()).events.length
  await host.prompt(a, largeTurn("the payment retries"))
  const settledAt = Date.now()

  // when 1: 세션을 깨우지 않는 알림을 넣는다
  const notice = await host.client.session.synthetic(
    { sessionID: a.sessionID, text: "Background note: the nightly export finished.", resume: false },
    host.options,
  )
  host.observations.notice = notice
  const pending = await host.client.session.inbox.list({ sessionID: a.sessionID }, host.options)
  host.observations.inboxAfterNotice = pending
  check(JSON.stringify(pending).includes(String(notice.id)), "the resume:false notice is not in the session inbox")

  // then 2: idle 창이 지나도 dream이 없다. 알림은 아직 inbox에 있고 세션은 idle이다
  await Bun.sleep(Math.max(0, settledAt + IDLE_MS + 15_000 - Date.now()))
  const atFire = await sessionTime(host, a.sessionID)
  const stillPending = await host.client.session.inbox.list({ sessionID: a.sessionID }, host.options)
  host.observations.atTimerFire = { time: atFire, busy: busy(atFire), dreams: dreamRuns(paths), inbox: stillPending }
  check(!busy(atFire), "the session was busy when the idle timer fired; the pending-input case was not exercised")
  check(JSON.stringify(stillPending).includes(String(notice.id)), "the notice left the inbox before the idle timer fired")
  check(dreamRuns(paths).length === 0, "an idle dream started while the session had pending input")

  // when 3: 새 입력이 세션을 깨우고 알림을 전달한다
  await host.prompt(a, "Reply with the single word OK. Do not call the memory tool.")
  const delivered = await host.client.session.inbox.list({ sessionID: a.sessionID }, host.options)
  host.observations.inboxAfterWake = delivered
  check(!JSON.stringify(delivered).includes(String(notice.id)), "the notice is still pending after the session woke")
  host.observations.events = (await host.events()).events.slice(before).map((event) => event.type)
    .filter((type) => type.startsWith("session.inbox.") || type.startsWith("session.execution."))

  // then 3: 대기 입력이 없는 idle 창이 지나면 origin idle의 dream이 예약된다
  const run = await waitForDream(paths, "idle", host.options.signal)
  host.observations.idleDream = { runId: run.runId, ledger: run.ledger }
}
