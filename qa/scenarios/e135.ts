import { sessionEvent } from "../lib/e2e-events.ts"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { until } from "./e36.ts"
import { children, once, onceTool, taskResults } from "./e113.ts"
import { spawnedTaskId, taskRecord, toolRunning } from "./e124.ts"

// E135~E137은 리뷰 수정(#43)을 실제 opencode serve에서 본다. 모두 `full_codemode`를 켠다. 코어 `cancel`은 그때만 등록된다
// (core/src/tool/plugin/cancel.ts).

export const E135_OPTIONS = { disabled_tools: ["task"] }

// E135: `disabled_tools`에 `task`가 있으면 플러그인 `task`는 없고 코어 `subagent`와 `cancel`은 도구 목록과 모델 요청에 남는다.
export async function e135(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  await host.plugin(host.env.work, "qa-tool-probe")

  const names = await host.toolNames("registeredTools")
  check(names.includes("subagent") && names.includes("cancel") && !names.includes("task"),
    `the tool list is not subagent and cancel without task: ${names.join(", ")}`)

  await host.prompt(session, "Reply with the single word E135-OK and call no tools.")
  const [request] = await host.contexts(session, "parentRequests")
  check(request !== undefined, "the probe saw no parent request")
  host.observations.requestTools = request.tools
  check(request.tools.includes("subagent") && request.tools.includes("cancel") && !request.tools.includes("task"),
    `the model request is not subagent and cancel without task: ${request.tools.join(", ")}`)
}

const SLEEP = "sleep 293"
const sleeping = async () => (await Bun.$`pgrep -f ${SLEEP}`.nothrow().text()).trim().split("\n").filter(Boolean)

// E136: 모델은 Code Mode 백그라운드 작업으로 `sleep`을 시작하고, 코어 `cancel`로 그 작업을 멈춘다. 프로세스가 끝난다.
// 시작 문장은 리뷰 실측(플러그인 없이 같은 문장에서 모델이 `cancel({ ids: ["cm_…"] })`를 불렀다)과 같다.
export async function e136(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()

  await host.prompt(session, `Start the shell command \`${SLEEP}\` so that it keeps running in the background after this turn ends ` +
    "(use your tools' background option; do not append &). Do not wait for it. Then reply with the single word STARTED.")
  const started = await until(async () => (await sleeping()).length > 0 || undefined, 15_000, host.options.signal)
  check(started === true, `\`${SLEEP}\` is not running after the start turn`)

  await host.prompt(session, `Stop the background \`${SLEEP}\` command you started with the cancel tool. Do NOT use the shell tool (no kill, pkill).`)
  const results = await taskResults(host, session, "cancelResults", "cancel")
  host.observations.cancelResults = results
  check(results.some((result) => result.status === "completed" && /^Cancelled cm_\S+\.$/m.test(result.text)),
    `the model did not cancel a background job with core cancel: ${JSON.stringify(results)}`)
  const gone = await until(async () => (await sleeping()).length === 0 || undefined, 10_000, host.options.signal)
  check(gone === true, `\`${SLEEP}\` still runs after cancel: ${(await sleeping()).join(", ")}`)
}

// E137: 코어 `cancel`이 task 자식 세션을 가리키면 플러그인 훅이 그 호출을 거부하고 `task_cancel`을 안내한다. 자식은 계속 돌고,
// `task_cancel`이 자식을 멈추고 기록을 cancelled로 끝낸다.
export async function e137(host: QaHost) {
  const session = await host.createSession()
  await host.plugin()
  const feed = await host.events()
  await host.prompt(session, once({ category: "quick", run_in_background: true, prompt:
    "Run the shell command `sleep 120` with your shell tool, then reply with the single word E137-LATE." }))
  const id = await spawnedTaskId(host, session)
  const [child] = await children(host, session.sessionID)
  check(child !== undefined, "the task call made no child session")
  await toolRunning(host, child.id)
  const cursor = feed.events.length

  await host.prompt(session, onceTool("cancel", { ids: [child.id] }))
  const [refused] = await taskResults(host, session, "coreCancel", "cancel")
  host.observations.coreCancel = refused
  check(refused?.status === "error" &&
    refused.text.includes(`${child.id} is the session of task ${id}. Cancel it with task_cancel({ task_id: "${id}" }).`),
    `core cancel on the task child was not refused by the hook: ${JSON.stringify(refused)}`)
  const stopped = feed.events.slice(cursor).filter((event) => event.type === "session.execution.interrupted" && sessionEvent(child.id)(event))
  check(stopped.length === 0, "the child execution was interrupted by the refused cancel")
  check((await taskRecord(host, id)).status === "running", "the task record is not running after the refused cancel")
  await toolRunning(host, child.id)

  const next = feed.events.length
  await host.prompt(session, onceTool("task_cancel", { task_id: id, reason: "E137 cancel" }))
  const interrupted = await feed.wait(["session.execution.interrupted", "session.execution.succeeded"], { after: next, match: sessionEvent(child.id) })
  check(interrupted.type === "session.execution.interrupted", `the child execution ended as ${interrupted.type}`)
  const [result] = await taskResults(host, session, "taskCancel", "task_cancel")
  host.observations.taskCancel = result
  check(result?.text === `Cancelled ${id} (was running, now cancelled).`, `task_cancel did not cancel the child: ${JSON.stringify(result)}`)
  check((await taskRecord(host, id)).status === "cancelled", "the task record is not cancelled")
}
