// 실측 스크립트: 사용자 Stop으로 멈춘 노드 세션이 실행을 다시 시작하면, 어댑터가 `session.execution.started`와 `session.step.started`
// 에서 다시 보내는 interrupt(`task-manager.ts`)가 노드 세션에 `session.execution.interrupted`를 몇 번 만드는지 본다.
// 두 번 오면 두 번째 사건이 사용자 Stop으로 처리된다. 그러면 `ownInterrupt`의 표시를 세션별 개수로 세야 한다.
import { join } from "node:path"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { QaHost } from "./lib/e2e-host.ts"
import { node, nodePrompt, startText, waitForRun, workflowSessions } from "./scenarios/workflow-support.ts"

const out: Record<string, unknown> = {}
const spec = process.env.QA_PLUGIN_SPEC ?? join(import.meta.dir, "..")
const env = await createQaEnv({ pluginSpec: spec })
const host = new QaHost(env, AbortSignal.timeout(1_200_000))
const sid = (e: unknown) => (e as { data?: { sessionID?: string } }).data?.sessionID
const brief = (e: unknown) => ({ type: (e as { type: string }).type, data: (e as { data?: unknown }).data })
const DEFINITION = {
  key: "reinterrupt-observe",
  name: "Reinterrupt observe",
  nodes: [{ id: "long", category: "quick", prompt: nodePrompt("Run the shell command `sleep 45` with your shell tool, then reply with the single word LONG-DONE.") }],
} as const
try {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  await host.client.session.prompt({ sessionID: session.sessionID,
    text: startText(DEFINITION, "Then call the workflow tool once more with action \"wait\", that run_id and detach false. Then end your turn.") }, host.options)
  const running = await waitForRun(host, "running", (run) => run.runKey === DEFINITION.key && node(run, "long").state === "running")
  const long = (await workflowSessions(host)).find((item) => item.metadata?.["nodeId"] === "long")
  if (long === undefined) throw new Error("the long node has no session")
  out.longSession = long.id
  // A. 사용자 Stop: 부모를 interrupt하면 어댑터가 노드를 멈추고 노드 세션을 interrupt한다.
  const stopCursor = feed.events.length
  out.A_interrupt = await env.request(`/api/session/${session.sessionID}/interrupt`, { method: "POST" })
  out.A_paused = (await waitForRun(host, "paused", (run) => run.runId === running.runId && node(run, "long").state === "paused")).status
  await host.idle(session)
  await host.idle({ sessionID: long.id })
  out.A_nodeEvents = feed.events.slice(stopCursor).filter((e) => sid(e) === long.id && /execution|step/.test((e as { type: string }).type)).map(brief)
  // B. 멈춘 노드 세션이 실행을 시작하게 한다(프롬프트). 어댑터는 그 실행을 다시 interrupt한다. 세 번 본다.
  for (const round of [1, 2, 3]) {
    const cursor = feed.events.length
    await host.client.session.prompt({ sessionID: long.id, text: "Reply with the single word PING." }, host.options)
    await host.idle({ sessionID: long.id })
    const events = feed.events.slice(cursor).filter((e) => sid(e) === long.id && /execution|step/.test((e as { type: string }).type))
    out[`B${round}_nodeEvents`] = events.map(brief)
    out[`B${round}_interruptedCount`] = events.filter((e) => (e as { type: string }).type === "session.execution.interrupted").length
  }
} catch (error) {
  out.error = String(error instanceof Error ? error.stack : error)
} finally {
  await host.close()
  out.cleanup = await env.stop()
  const path = join(process.env.EVIDENCE_DIR ?? ".", "workflow-reinterrupt-observe.json")
  await writeEvidence(path, JSON.stringify(out, null, 2))
  console.log(path)
}
