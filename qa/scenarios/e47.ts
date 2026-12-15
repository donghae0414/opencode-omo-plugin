import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { SEED } from "./e44.ts"
import { dreamRuns, largeTurn, memoryPaths, waitForDream } from "./dream-support.ts"

// E47은 dream idle trigger를 실제 서버에서 확인한다(omo dream-trigger.ts, dream-trigger-gates.ts, 오너 결정 B3b-Q2).
// `memory.dream.idle_minutes: 1`이다.
// 1. 미반영 양이 8192 바이트를 넘는 turn이 끝나면 타이머가 걸린다. 1분 안에 새 입력이 오면 타이머는 지워진다. 첫 turn 끝에서 1분이
//    지나도 dream이 없다.
// 2. 새 turn은 background shell(`sleep 45`)을 시작하고 끝난다. 타이머가 다시 걸린다. shell이 끝나면 opencode가 그 알림으로 세션을
//    깨운다(사용자 입력이 아님). 깨운 turn은 foreground `sleep 40`으로 바쁘다. 깨운 실행의 시작 이벤트 `session.execution.started`가
//    타이머를 지우므로 타이머가 fire하지 않고 dream이 없다. 바쁜 동안 `session.get`의 `time.busy`가 `time.idle`보다 늦은 것을 기록한다.
//    fire 때의 busy probe는 이 시나리오에서 실행되지 않는다. 그 probe는 단위 테스트 `test/memory/session-input-watch.test.ts`가 확인한다.
// 3. 깨운 turn이 끝나고 1분 동안 입력이 없으면 dream run이 예약된다. run ledger의 origin은 idle이다.
export const E47_OPTIONS = {
  memory: { reflection: { trigger: { step_count: 0 } }, dream: { idle_minutes: 1 } },
  categories: { quick: { model: "openai/gpt-6-luna" } },
}

const IDLE_MS = 60_000
const WAKE =
  "Use the shell tool with background set to true to run `sleep 45 && echo shell-done`. Do not wait for it now: reply with the single " +
  "word STARTED. Later, when you are told that the command finished, use the shell tool in the foreground to run `sleep 40`, then reply " +
  "with the single word FINISHED."

type Time = { readonly busy?: number; readonly idle?: number }

async function sessionTime(host: QaHost, sessionID: string): Promise<Time> {
  const info = await host.env.request(`/api/session/${sessionID}`)
  const data = (info as { data?: { time?: Time } }).data
  return data?.time ?? {}
}

const busy = (time: Time) => time.busy !== undefined && (time.idle === undefined || time.busy > time.idle)

/** `condition`이 참이 될 때까지 짧게 다시 읽는다. 세션 시각은 파일 변경이 아니므로 볼 수 있는 이벤트가 없다. 시간 제한은 시나리오 제한이다. */
async function until<T>(read: () => Promise<T | undefined>, signal: AbortSignal): Promise<T> {
  for (;;) {
    signal.throwIfAborted()
    const value = await read()
    if (value !== undefined) return value
    await Bun.sleep(1_000)
  }
}

export async function e47(host: QaHost) {
  // given
  const paths = memoryPaths(host)
  const a = await host.createSession()
  await host.plugin()
  await host.prompt(a, SEED)
  await host.prompt(a, largeTurn("the billing service"))
  const firstSettle = Date.now()
  host.observations.idleAfterTurn = await sessionTime(host, a.sessionID)

  // when 1: 창 안에 새 입력
  await Bun.sleep(IDLE_MS - 25_000)
  const after = (await host.events()).events.length
  await host.prompt(a, WAKE)
  const wakeSettle = Date.now()

  // then 1: 첫 turn 끝에서 1분이 지나도 dream이 없다
  await Bun.sleep(Math.max(0, firstSettle + IDLE_MS + 10_000 - Date.now()))
  host.observations.afterNewInput = dreamRuns(paths)
  check(dreamRuns(paths).length === 0, "a dream started although new input arrived inside the idle window")

  // when 2: shell 알림이 세션을 깨우고 깨운 turn이 바쁘다
  const woke = await until(async () => {
    const time = await sessionTime(host, a.sessionID)
    return busy(time) && time.busy !== undefined && time.busy > wakeSettle ? time : undefined
  }, host.options.signal)
  host.observations.busyTime = woke
  host.observations.events = (await host.events()).events.slice(after).map((event) => event.type).filter((type) => type.startsWith("session."))

  // then 2: WAKE turn 끝에서 1분이 지난 때 세션은 바쁘고 dream이 없다(실행 시작 이벤트가 타이머를 지웠다)
  await Bun.sleep(Math.max(0, wakeSettle + IDLE_MS + 5_000 - Date.now()))
  const atFire = await sessionTime(host, a.sessionID)
  host.observations.atTimerFire = { time: atFire, busy: busy(atFire), dreams: dreamRuns(paths) }
  check(busy(atFire), "the woken turn ended before the idle timer fired; the busy case was not exercised")
  check(dreamRuns(paths).length === 0, "a dream started while the session was busy")

  // when 3: 깨운 turn이 끝나고 세션이 idle이다
  const idleAt = await until(async () => {
    const time = await sessionTime(host, a.sessionID)
    return busy(time) ? undefined : Date.now()
  }, host.options.signal)

  // then 3: idle 창이 지나면 origin idle의 dream이 예약된다
  const run = await waitForDream(paths, "idle", host.options.signal)
  const reservedAt = Date.parse(String(run.ledger.reservedAt ?? run.ledger.startedAt ?? ""))
  host.observations.idleDream = { runId: run.runId, ledger: run.ledger, idleAt, waitedMs: Date.now() - idleAt }
  check(Date.now() - idleAt >= IDLE_MS - 5_000 || (Number.isFinite(reservedAt) && reservedAt - idleAt >= IDLE_MS - 5_000), "the idle dream fired before the idle window passed")
}
