import { watch } from "node:fs"
import { readFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import { check, isRecord } from "../lib/e2e-host.ts"
import type { QaHost, Session } from "../lib/e2e-host.ts"
import { decodePausedNodes } from "../../src/workflow/engine/dag/paused-node-encoding.ts"

// E92~E101의 공통 도우미이다. run 상태는 모델의 답이 아니라 디스크의 workflow 저장소에서 읽는다.
// 저장소 위치는 omo 규칙의 기본값에서 폴더만 바꾼 것이다(결정 Q5): 프로젝트 `.opencode-omo/senpi-task`에 기록이 없으면 `~/.opencode-omo/agent/projects/<key>/senpi-task`이다.
// QA 서버의 HOME은 실행 루트 아래이므로 그 아래에서 찾는다.

export type WorkflowNodeSpec = {
  readonly id: string
  readonly prompt: string
  readonly category?: string
  readonly subagent_type?: string
  readonly dependsOn?: readonly string[]
  readonly load_skills?: readonly string[]
}
export type WorkflowDefinition = { readonly key: string; readonly name: string; readonly nodes: readonly WorkflowNodeSpec[] }

export type RunNode = {
  readonly id: string
  readonly state: string
  readonly taskId?: string
  readonly attempt: number
  readonly execAttempt?: number
  readonly output?: string
  readonly startedAt?: string
  readonly completedAt?: string
}
export type RunRecord = {
  readonly runId: string
  readonly runKey: string
  readonly status: string
  readonly parentSessionId: string
  readonly nodes: readonly RunNode[]
  readonly diagnostics: readonly Readonly<Record<string, unknown>>[]
}
export type RunEvent = Readonly<Record<string, unknown>> & { readonly type: string; readonly seq: number }

/** 노드 하나의 프롬프트이다. omo 노드 프롬프트 계약(TASK, STOP WHEN)을 지켜서 `start`의 경고가 생기지 않게 한다. */
export function nodePrompt(task: string): string {
  return `TASK: ${task}\nDELIVERABLE: your reply.\nSCOPE: this reply only; do not edit files.\nVERIFY: reread your reply.\nSTOP WHEN: you have replied.`
}

export function startText(definition: WorkflowDefinition, then = "Then end your turn without any other tool call.") {
  return `Call the workflow tool exactly once with action "start" and this exact definition: ${JSON.stringify(definition)}. ${then}`
}

export function waitText(runId: string) {
  return `Call the workflow tool exactly once with action "wait", run_id ${JSON.stringify(runId)} and detach false. Then end your turn without any other tool call.`
}

/** `~/.opencode-omo/agent/projects/<key>/senpi-task/dag`이다. 아직 없으면 undefined이다. */
export async function dagRoot(host: QaHost): Promise<string | undefined> {
  const projects = join(host.env.home, ".opencode-omo", "agent", "projects")
  const keys = await readdir(projects).catch(() => [] as string[])
  for (const key of keys) {
    const root = join(projects, key, "senpi-task", "dag")
    if ((await readdir(root).catch(() => undefined)) !== undefined) return root
  }
  return undefined
}

export async function runs(host: QaHost): Promise<RunRecord[]> {
  const root = await dagRoot(host)
  if (root === undefined) return []
  const names = (await readdir(join(root, "runs")).catch(() => [] as string[])).filter((name) => name.endsWith(".json"))
  // 디스크의 멈춘 노드는 이전 판과 맞게 `running` + `paused: true`이다(`paused-node-encoding.ts`). 저장소처럼 풀어서 읽는다.
  return Promise.all(names.map(async (name) => decodePausedNodes(JSON.parse(await readFile(join(root, "runs", name), "utf8")) as RunRecord)))
}

export async function runEvents(host: QaHost, runId: string): Promise<RunEvent[]> {
  const root = await dagRoot(host)
  check(root !== undefined, "the workflow store does not exist")
  const text = await readFile(join(root, "events", `${runId}.jsonl`), "utf8")
  return text.split("\n").filter((line) => line.trim().length > 0).map((line) => JSON.parse(line) as RunEvent)
}

/** 저장소가 바뀔 때마다 `predicate`를 다시 본다. 조건이 맞은 run을 돌려준다. 시간 제한을 넘으면 실패이다. */
export async function waitForRun(host: QaHost, label: string, predicate: (run: RunRecord) => boolean, timeoutMs = 240_000): Promise<RunRecord> {
  const deadline = AbortSignal.any([host.options.signal, AbortSignal.timeout(timeoutMs)])
  for (;;) {
    const found = (await runs(host)).find(predicate)
    if (found !== undefined) {
      host.observations[label] = found
      return found
    }
    const root = await dagRoot(host)
    const target = root === undefined ? host.env.home : root
    const changed = Promise.withResolvers<void>()
    const watcher = watch(target, { recursive: true }, () => changed.resolve())
    const onAbort = () => changed.reject(new Error(`${label}: the workflow run did not reach the expected state in time`))
    deadline.addEventListener("abort", onAbort, { once: true })
    try {
      // 감시를 건 뒤에 한 번 더 읽는다. 감시 전에 바뀐 것을 놓치지 않는다.
      const again = (await runs(host)).find(predicate)
      if (again !== undefined) {
        host.observations[label] = again
        return again
      }
      await changed.promise
    } finally {
      watcher.close()
      deadline.removeEventListener("abort", onAbort)
    }
  }
}

export function node(run: RunRecord, id: string): RunNode {
  const found = run.nodes.find((item) => item.id === id)
  check(found !== undefined, `run ${run.runId} has no node ${id}`)
  return found
}

/** 이 플러그인이 workflow 노드로 만든 opencode 세션이다(parentID 없음, 내부 세션 표시). */
export async function workflowSessions(host: QaHost, directory = host.env.work) {
  const { data } = await host.client.session.list({ directory }, host.options)
  return data.filter((session) => isRecord(session.metadata) && session.metadata["opencode-omo-plugin.internal"] === "workflow")
}

/** 기록에 `text`가 있는 workflow 노드 세션과 그 기록이다. */
export async function nodeSessionWith(host: QaHost, text: string, label: string) {
  for (const session of await workflowSessions(host)) {
    const messages = await host.client.session.context({ sessionID: session.id }, host.options)
    if (JSON.stringify(messages).includes(text)) {
      host.transcripts[label] = messages
      return { session, messages }
    }
  }
  check(false, `no workflow node session mentions ${text}`)
}

/**
 * 부모 세션에서 끝난 `workflow` 결과의 텍스트이다. 도구 설명이 Code Mode `execute` 안에서 부르기를 권하므로, 모델은 직접 부르거나
 * `execute` 프로그램 안에서 부른다(실측 E93). 두 경우의 출력을 모두 돌려준다.
 */
export async function workflowOutputs(host: QaHost, session: Pick<Session, "sessionID">, label: string) {
  const messages = await host.transcript(session, label)
  return messages.flatMap((message) => message.type === "assistant" ? message.content.flatMap((part) =>
    part.type === "tool" && (part.name === "workflow" || part.name === "execute") && part.state.status === "completed"
      ? [JSON.stringify(part.state.content)] : []) : [])
}

/** 부모 세션의 `workflow` 도구 호출이다(직접 호출만). */
export async function workflowCalls(host: QaHost, session: Pick<Session, "sessionID">, label: string) {
  const messages = await host.transcript(session, label)
  return messages.flatMap((message) => message.type === "assistant" ? message.content.flatMap((part) =>
    part.type === "tool" && part.name === "workflow" ? [part] : []) : [])
}
