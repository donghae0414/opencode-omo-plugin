// 임시 실측 스크립트: workflow 어댑터의 가짜 세션을 만들기 전에 실제 opencode serve의 세션 동작을 본다.
import { join } from "node:path"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { QaHost } from "./lib/e2e-host.ts"

const out: Record<string, unknown> = {}
const env = await createQaEnv({ pluginSpec: "none", plugins: ["-opencode.goal"] })
const host = new QaHost(env, AbortSignal.timeout(1_500_000))
const t0 = () => performance.now()
const req = (path: string, init: RequestInit = {}) => env.request(path, { ...init, signal: AbortSignal.timeout(600_000) })
const post = (path: string, body?: unknown) => req(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const get = (id: string) => req(`/api/session/${id}`) as Promise<{ data: Record<string, unknown> }>
const messages = async (id: string) => {
  const r = await req(`/api/session/${id}/message`) as { data: Array<Record<string, unknown>> }
  return r.data.map((m) => ({ type: m.type, text: typeof m.text === "string" ? m.text.slice(0, 300) : Array.isArray(m.content) ? JSON.stringify(m.content).slice(0, 400) : undefined }))
}
const create = async (label: string) => {
  const r = await post("/api/session", { location: { directory: env.work }, metadata: { "opencode-omo-plugin.internal": "workflow-observe", run: label } }) as { data: { id: string } }
  return r.data.id
}
const info = async (id: string) => {
  const { data } = await get(id)
  return { parentID: data.parentID, outcome: data.outcome, time: data.time, metadata: data.metadata }
}
try {
  const feed = await host.events()
  // A. 만들기
  const a = await create("A")
  out.A_created = await info(a)
  // B. prompt는 바로 돌아오는가
  let s = t0()
  const prompted = await post(`/api/session/${a}/prompt`, { text: "Reply with the single word OK. Call no tools." })
  out.B_promptMs = Math.round(t0() - s)
  out.B_promptResult = prompted
  out.B_afterPrompt = await info(a)
  s = t0()
  await post(`/api/experimental/session/${a}/wait`)
  out.B_waitMs = Math.round(t0() - s)
  out.B_afterWait = await info(a)
  out.B_messages = await messages(a)
  s = t0()
  await post(`/api/experimental/session/${a}/wait`)
  out.B_idleWaitMs = Math.round(t0() - s)

  // C. 실행 중 interrupt
  const c = await create("C")
  let cursor = feed.events.length
  await post(`/api/session/${c}/prompt`, { text: "Run the shell command `sleep 40` with the bash tool, then reply with the single word DONE." })
  await feed.wait("session.step.started", { after: cursor, match: (e) => (e as { data?: { sessionID?: string } }).data?.sessionID === c })
  out.C_running = await info(c)
  s = t0()
  out.C_interrupt = await post(`/api/session/${c}/interrupt`)
  out.C_interruptMs = Math.round(t0() - s)
  await post(`/api/experimental/session/${c}/wait`)
  out.C_afterWait = await info(c)
  out.C_interruptIdle = await post(`/api/session/${c}/interrupt`)
  out.C_events = feed.events.slice(cursor).filter((e) => JSON.stringify(e).includes(c)).map((e) => e.type)

  // D. steer와 queue
  const d = await create("D")
  cursor = feed.events.length
  await post(`/api/session/${d}/prompt`, { text: "Run the shell command `sleep 15` with the bash tool, then reply with the single word DONE." })
  await feed.wait("session.step.started", { after: cursor, match: (e) => (e as { data?: { sessionID?: string } }).data?.sessionID === d })
  out.D_steer = await post(`/api/session/${d}/prompt`, { text: "Also add the word BANANA to your final reply.", delivery: "steer" })
  out.D_queue = await post(`/api/session/${d}/prompt`, { text: "Now reply with the single word QUEUED.", delivery: "queue" })
  await post(`/api/experimental/session/${d}/wait`)
  out.D_afterWait = await info(d)
  out.D_messages = await messages(d)
  out.D_events = feed.events.slice(cursor).filter((e) => JSON.stringify(e).includes(d)).map((e) => e.type)

  // E. 끝난 세션에 다시 보내기(revive)
  cursor = feed.events.length
  await post(`/api/session/${a}/prompt`, { text: "What single word did you reply with before? Reply with that word followed by AGAIN." })
  await post(`/api/experimental/session/${a}/wait`)
  out.E_afterWait = await info(a)
  out.E_messages = (await messages(a)).slice(-2)

  // F. 실행 중 SIGKILL 재시작
  const f = await create("F")
  cursor = feed.events.length
  await post(`/api/session/${f}/prompt`, { text: "Run the shell command `sleep 20` with the bash tool, then reply with the single word FDONE." })
  await feed.wait("session.step.started", { after: cursor, match: (e) => (e as { data?: { sessionID?: string } }).data?.sessionID === f })
  out.F_before = await info(f)
  await host.restart({ graceful: false })
  out.F_afterRestart = await info(f)
  const feed2 = await host.events()
  s = t0()
  await post(`/api/experimental/session/${f}/wait`)
  out.F_waitMs = Math.round(t0() - s)
  out.F_afterWait = await info(f)
  out.F_messages = await messages(f)
  out.F_eventsAfter = feed2.events.filter((e) => JSON.stringify(e).includes(f)).map((e) => e.type)

  // G. 실행 중 graceful 재시작
  const g = await create("G")
  let cursor2 = feed2.events.length
  await post(`/api/session/${g}/prompt`, { text: "Run the shell command `sleep 20` with the bash tool, then reply with the single word GDONE." })
  await feed2.wait("session.step.started", { after: cursor2, match: (e) => (e as { data?: { sessionID?: string } }).data?.sessionID === g })
  await host.restart({ graceful: true })
  out.G_afterRestart = await info(g)
  const feed3 = await host.events()
  s = t0()
  await post(`/api/experimental/session/${g}/wait`)
  out.G_waitMs = Math.round(t0() - s)
  out.G_afterWait = await info(g)
  out.G_messages = await messages(g)
  out.G_eventsAfter = feed3.events.filter((e) => JSON.stringify(e).includes(g)).map((e) => e.type)

  // H. 지운 세션
  await req(`/api/session/${d}`, { method: "DELETE" })
  out.H_get = await get(d).then((r) => r, (e) => String(e))
  out.H_prompt = await post(`/api/session/${d}/prompt`, { text: "hi" }).then((r) => r, (e) => String(e))
} catch (error) {
  out.error = String(error instanceof Error ? error.stack : error)
} finally {
  await host.close()
  out.cleanup = await env.stop()
  const path = join(process.env.EVIDENCE_DIR ?? ".", "workflow-observe.json")
  await writeEvidence(path, JSON.stringify(out, null, 2))
  console.log(path)
}
