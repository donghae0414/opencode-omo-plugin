// 실측 스크립트: footer의 1초 갱신이 TUI가 따라가는 세션(최근에 `status` RPC를 부른 세션)에서만 도는지 실제 opencode serve에서 본다.
// 사용자 Stop으로 멈춘 run의 checkpoint 파일에 살아 있는 pid(이 스크립트)를 lease 주인으로 직접 쓴다. runtime을 거치지 않으므로
// run 사건도 checkpoint 쓰기 알림도 없다. 머리 줄은 `paused`에서 `resuming`으로 바뀌므로, 서버가 그 줄을 보내면 1초 갱신이 돈 것이다.
// 검사:
// - A: `status`를 부르지 않은 세션에는 lease를 써도 줄이 오지 않는다(`pushed`가 빈 배열).
// - B: `status`를 부른 뒤에는 `resuming`, lease를 지우면 `paused`, 다시 쓰면 `resuming` 줄이 `PUSH_CAP_MS` 안에 온다.
// - C: 마지막 `status` 뒤 따라가기 기간(15초)이 지나면 lease를 지워도 줄이 오지 않는다(`pushed`가 빈 배열).
//   bun run qa/workflow-follow-refresh-observe.ts   모든 검사가 맞으면 종료 코드 0, 하나라도 어긋나거나 오류가 있으면 1이다.
//   EVIDENCE_DIR=<dir>      관측 JSON을 쓸 디렉터리(기본: 새 임시 디렉터리)
//   QA_PLUGIN_SPEC=<spec>   검사할 플러그인 spec(기본: 이 checkout)
import { mkdtemp, readFile, rename, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { WorkflowStatus } from "../src/rpc.ts"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { QaHost, check } from "./lib/e2e-host.ts"
import { dagRoot, node, nodePrompt, startText, waitForRun } from "./scenarios/workflow-support.ts"

type Event = { readonly type: string; readonly data?: Readonly<Record<string, unknown>> & { readonly sessionID?: string } }

const WORKFLOW_RPC = "opencode-omo-plugin-workflow"
const WINDOW_MS = 4_000
/** 기다리는 줄이 와야 하는 상한이다. 1초 갱신이나 250ms debounce로 오므로 넉넉하다. */
const PUSH_CAP_MS = 15_000
const DEFINITION = {
  key: "follow-refresh",
  name: "Follow refresh",
  nodes: [{ id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 60` with your shell tool, then reply with the single word LONG-DONE.") }],
} as const

const out: Record<string, unknown> = {}
const log: { readonly at: string; readonly what: string; readonly rows?: readonly string[] }[] = []
const note = (what: string, rows?: readonly string[]) => log.push({ at: new Date().toISOString(), what, ...(rows === undefined ? {} : { rows }) })
const spec = process.env.QA_PLUGIN_SPEC ?? join(import.meta.dir, "..")
const evidence = process.env.EVIDENCE_DIR ?? await mkdtemp(join(tmpdir(), "workflow-follow-refresh-"))
const env = await createQaEnv({ pluginSpec: spec })
const host = new QaHost(env, AbortSignal.timeout(600_000))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
try {
  await host.plugin()
  const feed = await host.events()
  const session = await host.createSession()
  const status = async (label: string) => {
    const result = await host.client.rpc.call({
      rpcID: WORKFLOW_RPC, method: "status", location: { directory: host.env.work }, input: { sessionID: session.sessionID },
    }, host.options)
    const rows = (result.output as WorkflowStatus).rows
    note(`status ${label}`, rows)
    return rows
  }
  const pushedSince = (cursor: number) => feed.events.slice(cursor)
    .filter((event) => (event as Event).type === `rpc.${WORKFLOW_RPC}.changed` && (event as Event).data?.sessionID === session.sessionID)
    .map((event) => (event as Event).data?.rows as readonly string[])
  const waitPushed = async (cursor: number, label: string, match: (rows: readonly string[]) => boolean) => {
    const pushed = feed.wait(`rpc.${WORKFLOW_RPC}.changed` as never, {
      after: cursor,
      match: (item: unknown) => (item as Event).data?.sessionID === session.sessionID && match((item as Event).data?.rows as readonly string[]),
    }).then((event) => (event as unknown as Event).data?.rows as readonly string[])
    // 상한이 먼저 끝나면 이 wait는 feed를 닫을 때 거부된다. 처리하지 않은 거부로 끝나지 않게 한다.
    pushed.catch(() => undefined)
    const late = Promise.withResolvers<undefined>()
    const timer = setTimeout(() => late.resolve(undefined), PUSH_CAP_MS)
    const rows = await Promise.race([pushed, late.promise])
    clearTimeout(timer)
    check(rows !== undefined, `no ${label} rows arrived within ${PUSH_CAP_MS}ms`)
    note(`pushed ${label}`, rows)
  }

  // given: E108처럼 부모가 run을 기다리는 동안 사용자 Stop을 보내 run을 멈춘다. 이 세션에서는 아직 `status`를 부르지 않았다.
  const startCursor = feed.events.length
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: startText(DEFINITION, "Then call the workflow tool once more with action \"wait\", that run_id and detach false. Then end your turn.") }, host.options)
  const running = await waitForRun(host, "running", (run) => run.runKey === DEFINITION.key && node(run, "long").state === "running")
  await waitPushed(startCursor, "running", (rows) => rows.length === 1 && rows[0]!.startsWith("▶ Follow refresh running"))
  await pause(5_000)
  const stopCursor = feed.events.length
  out.interrupt = await host.env.request(`/api/session/${session.sessionID}/interrupt`, { method: "POST" })
  await waitForRun(host, "paused", (run) => run.runId === running.runId && run.status === "paused")
  await waitPushed(stopCursor, "paused", (rows) => rows.length === 1 && rows[0]!.startsWith("· Follow refresh paused"))
  await host.idle(session)

  const root = await dagRoot(host)
  check(root !== undefined, "no dag root")
  const file = join(root, "runs", `${running.runId}.json`)
  const setLease = async (pid: number | undefined, label: string) => {
    const record = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>
    if (pid === undefined) delete record.leaseHolderPid
    else record.leaseHolderPid = pid
    await writeFile(`${file}.probe`, JSON.stringify(record, null, 2))
    await rename(`${file}.probe`, file)
    note(`file ${label}`)
  }

  // A. 따라가지 않는 세션: lease를 써도 서버는 줄을 보내지 않는다.
  const notFollowed = feed.events.length
  await setLease(process.pid, "lease=probe (not followed)")
  await pause(WINDOW_MS)
  const a = pushedSince(notFollowed)
  out.A_notFollowed_pushed = a
  check(a.length === 0, `A: rows were pushed to a session that never called status: ${JSON.stringify(a)}`)

  // B. `status`를 부르면 따라가는 세션이다. 1초 갱신이 사건 없이 바뀐 줄을 보낸다.
  const followed = feed.events.length
  out.B_status = await status("follow")
  await waitPushed(followed, "resuming after status", (rows) => rows[0]?.startsWith("· Follow refresh resuming") === true)
  const released = feed.events.length
  await setLease(undefined, "lease removed (followed)")
  await waitPushed(released, "paused after lease removed", (rows) => rows[0]?.startsWith("· Follow refresh paused") === true)
  await pause(3_000)
  await status("heartbeat")
  const retaken = feed.events.length
  await setLease(process.pid, "lease=probe (followed)")
  await waitPushed(retaken, "resuming after lease written", (rows) => rows[0]?.startsWith("· Follow refresh resuming") === true)
  const lastStatusAt = Date.now()

  // C. `status`가 더 오지 않으면 따라가기 기간(15초) 뒤 1초 갱신이 멈춘다.
  await pause(15_000 + 2_000 - (Date.now() - lastStatusAt))
  const stopped = feed.events.length
  await setLease(undefined, "lease removed (follow window over)")
  await pause(WINDOW_MS)
  const c = pushedSince(stopped)
  out.C_afterWindow_pushed = c
  check(c.length === 0, `C: rows were pushed after the follow window ended: ${JSON.stringify(c)}`)

  // 정리: 다음 `status`는 지금 줄(paused)을 답한다.
  out.D_status = await status("final")
} catch (error) { // no-excuse-ok: catch -- CLI 경계이다. 오류를 JSON에 적고 종료 코드 1로 끝낸다.
  out.error = String(error instanceof Error ? error.stack : error)
} finally {
  out.log = log
  await host.close()
  out.cleanup = await env.stop()
  out.pass = out.error === undefined
  const path = join(evidence, "workflow-follow-refresh-observe.json")
  await writeEvidence(path, JSON.stringify(out, null, 2))
  console.log(out.pass ? `PASS ${path}` : `FAIL ${String(out.error).split("\n")[0]} (${path})`)
  process.exitCode = out.pass ? 0 : 1
}
