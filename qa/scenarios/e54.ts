import { Database } from "bun:sqlite"
import { spawnSync } from "node:child_process"
import { createDecipheriv, createECDH, hkdfSync, randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { extractionSession } from "./e213.ts"

// E54는 facts 추출 세션의 푸시 알림과 정리를 실제 서버에서 본다. 단위 테스트 `test/memory/extractor.test.ts`의 푸시·sweep 테스트와
// `test/helpers/fake-context.ts`의 `session.list`는 여기서 본 동작을 따른다.
// 1. 휴대폰 하나를 등록하고(https relay, `packages/core/src/push/list.ts`는 https 주소만 받는다), relay가 받은 상자를 연다
//    (`packages/core/src/push/crypto.ts`: P-256 ECDH, HKDF, AES-256-GCM).
//    사용자 turn이 끝나면 그 세션의 turn 푸시가 relay에 온다. 그 settle이 시작한 추출 세션의 turn 푸시는 오지 않는다.
//    (실측: 추출기가 `session.wait` 뒤 바로 세션을 지우므로 푸시 훅이 돌 때 그 세션은 이미 없다. 훅은 세션을 읽지 못해 그대로 두고,
//    opencode는 삭제 이벤트가 훅 중인 알림에 남긴 clear 표시로 보내지 않는다. `packages/core/src/push/watcher.ts`의 `hooking`.)
//    내부 작업 표시가 있고 아직 지우지 않은 세션의 turn 푸시는 이 플러그인의 훅이 표시를 읽어 건너뛴다. 서버를 다시 시작한 뒤의
//    추출 세션처럼 이 프로세스가 만든 적이 없는 세션이다. 그래서 표시를 단 세션을 API로 직접 만들어 turn 하나를 돌린다.
// 2. 실행 중에 지운 세션의 turn 푸시는 opencode가 보내지 않는다(`packages/core/src/push/watcher.ts`의 `finished`가 세션을 읽는다).
// 3. 사용자 최상위 세션에서 /goal이 동작하고 그 turn의 푸시가 온다. 이 푸시가 1·2의 "오지 않음"을 확인하는 기준점이다.
// 4. 세션을 50개 넘게 만들고, 플러그인이 보는 `session.list`의 페이지 모양을 남긴다(fake `session.list`의 근거).
//    추출 세션이 있는 동안 서버를 SIGKILL로 죽이고 다시 켠다. 부팅 sweep은 마지막 갱신이 추출 기한(15분)보다 오래된 표시 세션만
//    지운다. QA가 15분을 기다릴 수는 없다. 그래서 플러그인을 로드하기 전에 서버 DB(`OPENCODE_DB`)의 `session_v2.time_updated`를
//    고쳐 세션을 기한 밖으로 만든다. opencode는 목록을 읽을 때마다 이 열을 DB에서 읽는다(`packages/core/src/session/store.ts`의 `list`).
//    표시를 단 세션(1b)만 기한 밖으로 만들면, 그 세션(목록의 뒤 페이지)은 지워지고 방금 죽은 서버의 추출 세션(기한 안,
//    다른 프로세스가 지금 추출하는 세션과 같은 경우)은 남는다. 사용자 세션은 남는다.
// 5. 남은 추출 세션을 기한 밖으로 만들고 서버를 다시 켜면 그 세션을 지운다.

// 추출기가 바로 돌도록 settle 한 번마다 실행한다(E53과 같은 설정).
export const E54_OPTIONS = { memory: { facts: { debounce_settles: 1 } } }
// 서버가 자체 서명 인증서의 relay에 보내도록 한다. 이 시나리오의 서버에만 준다.
export const E54_ENV = { NODE_TLS_REJECT_UNAUTHORIZED: "0" }
const CONTEXT = "OpenCode mobile notifications v2"
const TURN = "Two project facts for the record: The project uses Bun. The project lints with Biome. Reply with the single word OK and call no tools."
const SECOND_TURN = "One more project fact for the record: The project formats with Prettier. Reply with the single word OK and call no tools."
const SLOW_TOOL = "Run the shell command `sleep 60` with the shell tool, then reply with the single word DONE."
const GOAL = "Reply with the single word OK, then mark this goal complete with update_goal."
const INTERNAL_KEY = "opencode-omo-plugin.internal"
// 추출 세션의 표시 값이다(`src/memory/extractor.ts`의 `FACTS_AGENT`).
const FACTS_PURPOSE = "memory-facts"
const EXTRACTION_DEADLINE_MS = 150_000
// 부팅 sweep의 기한이다(`src/memory/facts/facts-run-storage.ts`의 `FACTS_DEADLINE_MS`).
const FACTS_DEADLINE_MS = 15 * 60_000
// opencode `Session.list`의 기본 limit(50)을 넘겨 목록이 여러 페이지가 되게 하는 사용자 세션 수이다.
const EXTRA_SESSIONS = 55

type ProbedPush = { type: string; sessionID: string; skip: boolean; finalSkip: boolean; session: { exists: boolean; internal: boolean } }
type Push = { readonly type: string; readonly sessionID: string; readonly id: string; readonly body: string; readonly at: number }

function relay(deviceID: string) {
  const dir = mkdtempSync(join(tmpdir(), "e54-relay-"))
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { encoding: "utf8" })
  check(made.status === 0, `openssl failed: ${made.stderr}`)
  const phone = createECDH("prime256v1")
  phone.generateKeys()
  const boxes: Array<{ readonly box: string; readonly silent?: boolean; readonly at: number }> = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert: readFileSync(join(dir, "cert.pem"), "utf8"), key: readFileSync(join(dir, "key.pem"), "utf8") },
    async fetch(request) {
      boxes.push({ ...(await request.json()) as { box: string; silent?: boolean }, at: Date.now() })
      return new Response(null, { status: 204 })
    },
  })
  let secret: Buffer | undefined
  const open = (box: string): Record<string, unknown> => {
    check(secret !== undefined, "the phone is not registered")
    const bytes = Buffer.from(box, "base64")
    const decipher = createDecipheriv("aes-256-gcm", secret, bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from(`${CONTEXT}:${deviceID}`, "utf8"))
    decipher.setAuthTag(bytes.subarray(bytes.length - 16))
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, bytes.length - 16)), decipher.final()]).toString("utf8"))
  }
  return {
    url: `https://127.0.0.1:${server.port}/push`,
    publicKey: phone.getPublicKey("base64"),
    agree(serverKey: string) {
      secret = Buffer.from(hkdfSync("sha256", phone.computeSecret(Buffer.from(serverKey, "base64")), Buffer.from(deviceID, "utf8"), CONTEXT, 32))
    },
    pushes: (): Push[] => boxes.filter((item) => item.silent !== true).map((item) => {
      const message = open(item.box)
      return { type: String(message.type), sessionID: String(message.sessionID), id: String(message.id), body: String(message.body), at: item.at }
    }),
    stop() {
      void server.stop(true)
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function api(host: QaHost, path: string, init: RequestInit = {}) {
  const response = await fetch(new URL(path, host.env.url), {
    ...init,
    headers: { authorization: `Basic ${Buffer.from(`opencode:${host.env.password}`).toString("base64")}`, "content-type": "application/json" },
    signal: host.options.signal,
  })
  const text = await response.text()
  check(response.ok, `${init.method ?? "GET"} ${path} answered ${response.status}: ${text}`)
  return text === "" ? undefined : JSON.parse(text) as unknown
}

// 목록은 50개씩 나뉜다. `cursor.next`가 없을 때까지 모두 읽는다.
async function sessions(host: QaHost) {
  const all: Array<{ id: string; title: string | undefined; internal: unknown }> = []
  let cursor: string | undefined
  do {
    const listed = await host.client.session.list({ directory: host.env.work, ...(cursor === undefined ? {} : { cursor }) }, host.options)
    all.push(...listed.data.map((session) => ({ id: session.id, title: session.title, internal: (session.metadata as Record<string, unknown> | undefined)?.[INTERNAL_KEY] ?? null })))
    cursor = listed.cursor.next ?? undefined
  } while (cursor !== undefined)
  return all
}

type ProbedPage = { sessions: Array<{ id: string; updatedType: string; updated: number }>; cursorKeys: string[]; next: string | null; previous: string | null }

// 플러그인이 `ctx.session.list`로 보는 페이지를 빈 페이지까지 모두 읽고 모양을 줄여 남긴다.
async function pluginPages(host: QaHost) {
  const pages: Array<{ count: number; cursorKeys: string[]; next: boolean; previous: boolean; updatedTypes: string[]; descending: boolean }> = []
  let cursor: string | undefined
  for (;;) {
    const result = await host.client.rpc.call({ rpcID: "qa-tool-probe", method: "list", location: { directory: host.env.work }, input: cursor === undefined ? {} : { cursor } }, host.options)
    check(isRecord(result.output) && isRecord(result.output.page), "invalid probed list page")
    const page = result.output.page as ProbedPage
    pages.push({
      count: page.sessions.length, cursorKeys: page.cursorKeys, next: page.next !== null, previous: page.previous !== null,
      updatedTypes: [...new Set(page.sessions.map((session) => session.updatedType))],
      descending: page.sessions.every((session, index) => index === 0 || page.sessions[index - 1]!.updated >= session.updated),
    })
    if (page.next === null || pages.length > 10) return pages
    cursor = page.next
  }
}

// 세션의 마지막 갱신 시각을 부팅 sweep 기한보다 일분 전으로 바꾼다. 서버가 같은 DB를 쓰는 동안 쓰므로 busy_timeout을 둔다.
function age(host: QaHost, ids: readonly string[]) {
  const db = new Database(String(host.env.env.OPENCODE_DB))
  try {
    db.exec("PRAGMA busy_timeout = 5000")
    const updated = Date.now() - FACTS_DEADLINE_MS - 60_000
    for (const id of ids) db.query("UPDATE session_v2 SET time_updated = ? WHERE id = ?").run(updated, id)
    return ids.map((id) => db.query("SELECT id, time_updated AS updated FROM session_v2 WHERE id = ?").get(id) as { id: string; updated: number } | null)
  } finally {
    db.close()
  }
}

async function probePushes(host: QaHost) {
  const result = await host.client.rpc.call({ rpcID: "qa-tool-probe", method: "pushes", location: { directory: host.env.work }, input: {} }, host.options)
  return isRecord(result.output) && Array.isArray(result.output.pushes) ? result.output.pushes as ProbedPush[] : []
}

// 이벤트 피드에는 세션 생성·삭제 이벤트가 없다(첫 실행의 영수증: 실행·step·inbox·rpc·plugin 이벤트뿐). 그래서 세션 목록을 짧은 간격으로 읽는다.
// 추출 세션은 모델 요청 몇 번 동안만 있으므로 E36의 1초 간격으로는 놓칠 수 있다.
async function poll<T>(read: () => Promise<T | undefined>, deadlineMs: number, signal: AbortSignal): Promise<T | undefined> {
  const end = Date.now() + deadlineMs
  for (;;) {
    const value = await read()
    if (value !== undefined || Date.now() > end || signal.aborted) return value
    await Bun.sleep(100)
  }
}

const turnPushes = (pushes: readonly Push[], session: Pick<Session, "sessionID">) => pushes.filter((push) => push.type === "turn" && push.sessionID === session.sessionID)

export async function e54(host: QaHost) {
  // 준비: 휴대폰 하나를 relay 주소로 등록한다
  const deviceID = randomUUID()
  const phone = relay(deviceID)
  try {
    const registered = await api(host, `/api/experimental/push/device/${deviceID}`, {
      method: "PUT",
      body: JSON.stringify({ callbackURL: phone.url, expiresAt: Date.now() + 3_600_000, publicKey: phone.publicKey, platform: "ios", name: "qa-phone" }),
    })
    check(isRecord(registered) && isRecord(registered.data) && typeof registered.data.publicKey === "string", "the device registration returned no server key")
    phone.agree(registered.data.publicKey)
    const talk = await host.createSession()
    await host.plugin()
    await host.plugin(host.env.work, "qa-tool-probe")
    await host.events()

    // 실행 1: 사용자 turn 하나. 그 settle이 추출 세션을 돌리고 지운다.
    await host.prompt(talk, TURN)
    const childID = await until(() => extractionSession(host, talk), EXTRACTION_DEADLINE_MS, host.options.signal)
    check(childID !== undefined, "no extraction session made a model request")
    host.observations.childID = childID
    const deleted = await until(async () => (await sessions(host)).some((session) => session.id === childID) ? undefined : true, EXTRACTION_DEADLINE_MS, host.options.signal)
    check(deleted === true, "the extraction session was not removed")

    // 실행 1b: 내부 작업 표시를 단 세션(이 프로세스가 만든 적이 없음)의 turn 하나. 세션은 지우지 않는다.
    // 부팅 sweep은 facts와 people-ask 표시만 기한으로 지운다(#28부터). 그래서 추출 세션과 같은 표시 값을 단다. 에이전트는 기본(build)이므로
    // 추출기의 재개 turn 처리(`memory-facts` 에이전트의 요청만 봄)는 이 세션을 지우지 않는다.
    const created = await api(host, "/api/session", { method: "POST", body: JSON.stringify({ location: { directory: host.env.work }, metadata: { [INTERNAL_KEY]: FACTS_PURPOSE } }) })
    check(isRecord(created) && isRecord(created.data) && typeof created.data.id === "string", "invalid created marked session")
    const marked = { sessionID: created.data.id, directory: host.env.work }
    host.observations.markedID = marked.sessionID
    await host.prompt(marked, "Reply with the single word OK and call no tools.")

    // 실행 2: 셸 도구가 실행 중인 세션을 지운다
    const gone = await host.createSession()
    host.observations.goneID = gone.sessionID
    await host.client.session.prompt({ sessionID: gone.sessionID, text: SLOW_TOOL }, host.options)
    const started = await until(async () => {
      const events = await host.toolEvents(gone, "goneToolEvents")
      return events.some((event) => event.tool === "shell" && event.hook === "before") ? true : undefined
    }, 60_000, host.options.signal)
    check(started === true, "the model did not start a shell call in the session to remove")
    await host.client.session.remove({ sessionID: gone.sessionID }, host.options)

    // 실행 3: 사용자 최상위 세션에서 /goal. 이 turn의 푸시가 relay에 오면 그 전의 푸시는 모두 처리된 것이다.
    const beforeGoal = turnPushes(phone.pushes(), talk).length
    await host.command(talk, GOAL)
    await host.idle(talk)
    const snapshot = await host.todo(talk, "goal")
    const goalPush = await until(async () => turnPushes(phone.pushes(), talk).length > beforeGoal ? true : undefined, 60_000, host.options.signal)

    // 확인 1~3: 실패해도 증거가 남도록 확인 전에 모두 모은다
    host.observations.relayPushes = phone.pushes()
    host.observations.probePushes = await probePushes(host)
    host.observations.goal = snapshot.goal
    const relayed = host.observations.relayPushes as Push[]
    const hooked = host.observations.probePushes as ProbedPush[]
    check(turnPushes(relayed, talk).length >= 2 && goalPush === true, "the user session's turn pushes did not reach the phone")
    check(!relayed.some((push) => push.sessionID === childID), "the extraction session's turn push reached the phone")
    // 표시를 단 세션은 훅 때 있었고 지우지 않았다. 그래도 relay에 오지 않았다면 건너뛴 것은 이 플러그인의 훅이다.
    const markedTurns = hooked.filter((push) => push.type === "turn" && push.sessionID === marked.sessionID)
    check(markedTurns.length > 0 && markedTurns.every((push) => push.session.exists && push.session.internal), "the marked session's turn did not reach the hooks while it existed")
    check(!relayed.some((push) => push.sessionID === marked.sessionID), "the marked internal session's turn push reached the phone")
    check(hooked.filter((push) => push.sessionID === talk.sessionID).every((push) => !push.finalSkip), "the user session's turn push was skipped")
    check(!relayed.some((push) => push.sessionID === gone.sessionID), "the removed session's turn push reached the phone")
    check(snapshot.goal?.status === "complete" && snapshot.goal.objective === GOAL, `the user session's goal ended ${String(snapshot.goal?.status)}`)

    // 실행 4: 세션을 50개 넘게 만들고 플러그인이 보는 페이지 모양을 남긴다
    for (let i = 0; i < EXTRA_SESSIONS; i++) await host.createSession()
    host.observations.pluginPages = await pluginPages(host)
    const probedPages = host.observations.pluginPages as Awaited<ReturnType<typeof pluginPages>>
    check(probedPages.length >= 3 && probedPages[0]!.count === 50 && probedPages.slice(0, -1).every((page) => page.count > 0 && page.next),
      "the plugin's session.list did not page by 50 with a next cursor on each non-empty page")
    check(probedPages.at(-1)!.count === 0 && !probedPages.at(-1)!.next, "the plugin's session.list did not end with an empty page without a next cursor")

    // 추출 세션이 생기면 바로 서버를 SIGKILL로 죽이고 다시 켠다
    await host.client.session.prompt({ sessionID: talk.sessionID, text: SECOND_TURN }, host.options)
    const listed = await poll(async () => {
      const now = await sessions(host)
      return now.some((session) => session.internal === FACTS_PURPOSE && session.id !== marked.sessionID) ? now : undefined
    }, EXTRACTION_DEADLINE_MS, host.options.signal)
    const leftoverID = listed?.find((session) => session.internal === FACTS_PURPOSE && session.id !== marked.sessionID)?.id
    host.observations.sessionsBeforeKill = listed ?? await sessions(host)
    const killedPid = host.env.serverPid
    const { stoppedAt } = await host.restart({ graceful: false })
    host.observations.kill = { pid: killedPid, stoppedAt, leftoverID }
    host.observations.sessionsAfterRestartBeforePlugin = await sessions(host)
    // 표시를 단 세션만 기한 밖으로 만든다. 남은 추출 세션은 방금 갱신되었으므로 기한 안이다.
    host.observations.agedMarked = age(host, [marked.sessionID])
    await host.plugin()
    // sweep은 목록을 모두 읽은 뒤에 지운다. 그래서 표시 세션이 없어진 뒤의 목록이 sweep의 결과이다.
    const swept = await until(async () => {
      const listed = await sessions(host)
      return listed.some((session) => session.id === marked.sessionID) ? undefined : listed
    }, 30_000, host.options.signal)
    host.observations.sessionsAfterSweep = swept ?? await sessions(host)

    // 확인 4
    const before = host.observations.sessionsBeforeKill as Array<{ id: string; internal: unknown }>
    const afterRestart = host.observations.sessionsAfterRestartBeforePlugin as Array<{ id: string; internal: unknown }>
    check(leftoverID !== undefined && before.some((session) => session.id === leftoverID && session.internal !== null), "no extraction session was listed before the kill")
    check(afterRestart.some((session) => session.id === leftoverID), "the extraction session did not survive the kill")
    check(afterRestart.findIndex((session) => session.id === marked.sessionID) >= 50, "the aged marked session was not on a later page")
    check(swept !== undefined, "the marked internal session past the deadline was not removed at plugin registration")
    check(swept.some((session) => session.id === leftoverID), "the extraction session within the deadline was removed at plugin registration")
    // 죽은 서버의 kibitzer 상주 세션은 소유자가 없으므로 sweep이 지운다(#28, `deps.sweepKibitzer`). 그래서 그 세션은 이 확인에서 뺀다.
    // 허용하는 id는 새 서버가 플러그인을 로드하기 전의 목록에 있던 kibitzer 세션(죽은 서버의 것)뿐이다.
    const kibitzerOf = (listed: ReadonlyArray<{ id: string; internal: unknown }>) => new Set(listed.filter((session) => session.internal === "memory-kibitzer").map((session) => session.id))
    const deadKibitzer = kibitzerOf(afterRestart)
    host.observations.deadKibitzer = [...deadKibitzer]
    check(afterRestart.every((session) => session.id === marked.sessionID || deadKibitzer.has(session.id) || swept.some((left) => left.id === session.id)), "a session other than the aged marked session was removed")

    // 실행 5: 남은 추출 세션을 기한 밖으로 만들고 서버를 다시 켠다
    await host.restart()
    host.observations.agedLeftover = age(host, [leftoverID])
    await host.plugin()
    const sweptAgain = await until(async () => {
      const listed = await sessions(host)
      return listed.some((session) => session.id === leftoverID) ? undefined : listed
    }, 30_000, host.options.signal)
    host.observations.sessionsAfterSecondSweep = sweptAgain ?? await sessions(host)

    // 확인 5
    check(sweptAgain !== undefined, "the leftover extraction session past the deadline was not removed at plugin registration")
    // 두 번째 서버는 이 restart로 끝났다. 그 서버의 kibitzer 세션은 sweep 결과 목록(`swept`)에 있던 것이다.
    const secondKibitzer = kibitzerOf(swept)
    check(swept.every((session) => session.id === leftoverID || secondKibitzer.has(session.id) || sweptAgain.some((left) => left.id === session.id)), "the second sweep removed a session other than the aged extraction session")
  } finally {
    phone.stop()
  }
}
