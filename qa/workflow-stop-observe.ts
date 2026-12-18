// 임시 실측 스크립트: workflow 사용자 Stop/Resume을 옮기기 전에, 부모 세션의 사용자 중단이 실제 opencode serve에서 무엇을 만드는지 본다.
import { join } from "node:path"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { QaHost } from "./lib/e2e-host.ts"
import { node, nodePrompt, runs, startText, waitForRun, workflowSessions } from "./scenarios/workflow-support.ts"

const out: Record<string, unknown> = {}
const spec = process.env.QA_PLUGIN_SPEC ?? join(import.meta.dir, "..")
const env = await createQaEnv({ pluginSpec: spec })
const host = new QaHost(env, AbortSignal.timeout(1_200_000))
const req = (path: string, init: RequestInit = {}) => env.request(path, { ...init, signal: AbortSignal.timeout(600_000) })
const post = (path: string, body?: unknown) => req(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const sid = (e: unknown) => (e as { data?: { sessionID?: string } }).data?.sessionID
const brief = (e: unknown) => ({ type: (e as { type: string }).type, data: (e as { data?: unknown }).data })
const DEFINITION = {
  key: "stop-observe",
  name: "Stop observe",
  nodes: [{ id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 45` with your shell tool, then reply with the single word LONG-DONE.") }],
} as const
try {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  // A. 부모가 run을 시작하고 wait(detach false)로 기다리는 동안 부모를 중단한다
  const cursor = feed.events.length
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: startText(DEFINITION, "Then call the workflow tool once more with action \"wait\", that run_id and detach false. Then end your turn.") }, host.options)
  const running = await waitForRun(host, "running", (run) => run.runKey === "stop-observe" && node(run, "long").state === "running")
  const [nodeSession] = await workflowSessions(host)
  out.A_nodeSession = nodeSession?.id
  out.A_parentBeforeInterrupt = (await req(`/api/session/${session.sessionID}`) as { data: { time: unknown } }).data.time
  out.A_interrupt = await post(`/api/session/${session.sessionID}/interrupt`)
  await host.idle(session)
  // 노드 세션이 이 중단으로 멈추는지 본다: 노드 세션 실행이 끝날 때까지 기다린다
  await feed.wait("session.execution.succeeded", { after: cursor, match: (e) => sid(e) === nodeSession?.id })
  out.A_parentEvents = feed.events.slice(cursor).filter((e) => sid(e) === session.sessionID && /execution|interrupted/.test((e as { type: string }).type)).map(brief)
  out.A_nodeEvents = feed.events.slice(cursor).filter((e) => sid(e) === nodeSession?.id && /execution/.test((e as { type: string }).type)).map(brief)
  out.A_runAfter = (await runs(host)).find((run) => run.runId === running.runId)
  out.A_parentMessages = (await host.transcript(session, "parent")).map((m) => ({ type: m.type, metadata: (m as { metadata?: unknown }).metadata }))
  // B. 쉬고 있는 부모를 중단한다
  const idleCursor = feed.events.length
  out.B_interruptIdle = await post(`/api/session/${session.sessionID}/interrupt`)
  out.B_events = feed.events.slice(idleCursor).filter((e) => sid(e) === session.sessionID).map(brief)
} catch (error) {
  out.error = String(error instanceof Error ? error.stack : error)
} finally {
  await host.close()
  out.cleanup = await env.stop()
  const path = join(process.env.EVIDENCE_DIR ?? ".", "workflow-stop-observe.json")
  await writeEvidence(path, JSON.stringify(out, null, 2))
  console.log(path)
}
