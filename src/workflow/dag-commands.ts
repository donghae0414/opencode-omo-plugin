// omo packages/omo-senpi/src/components/task/dag-commands.ts (oh-my-openagent 26b30fd7af)에서 옮겼다.
// `/dag [run_id]`는 읽기 전용이다. 인자가 없으면 이 세션의 run을 최대 20개 보이고, run id가 있으면 그 run의 wave 트리를 보인다.
// 텍스트(목록 줄, 머리 줄, wave 줄, 노드 줄, critical path, bottleneck)는 omo와 같다.
// 바꾼 점:
// - omo는 senpi 확장 명령(`pi.registerCommand`)이고 `ctx.ui.notify`로 보인다. 여기서는 `/goal`처럼 opencode 명령(`command.transform`)이고
//   TUI 알림(`notify`)으로 보인다. 목록과 상세는 `kind: "dag"` 알림이고, TUI는 그 알림을 스크롤 패널로 연다(결정 Q7). 빈 목록과
//   없는 run id는 한 줄이므로 표시가 없는 알림, 곧 toast이다(`/search`의 결과 없음과 같다).
// - opencode 명령은 언제나 세션 id를 받는다. 그래서 omo의 "세션 id 없음" 분기는 없다.
import type { Plugin } from "@opencode/plugin"
import type { Notice } from "../goal/notice"
import { normalizeRendererText } from "../memory/worker/renderer-text"

const LIST_LIMIT = 20
const EMPTY_STATE = "No dag runs in this session."
const CRITICAL_MARKER = "*critical*"
const TITLE = "/dag"

// dag 도메인 계약(engine/dag/types.ts)의 구조 사본이다. 명령은 연결된 DagManager를 읽기만 한다.
export type DagCommandRoute =
  | { readonly kind: "category"; readonly category: string }
  | { readonly kind: "agent"; readonly agent: string; readonly model?: string }

export interface DagCommandNodeError {
  readonly code: string
  readonly message: string
}

export interface DagCommandNode {
  readonly id: string
  readonly label?: string
  readonly state: string
  readonly route: DagCommandRoute
  readonly dependsOn: readonly string[]
  readonly attempt: number
  readonly taskId?: string
  readonly startedAt?: string
  readonly completedAt?: string
  readonly error?: DagCommandNodeError
}

export interface DagCommandEdge {
  readonly from: string
  readonly to: string
}

export interface DagCommandWave {
  readonly index: number
  readonly nodeIds: readonly string[]
}

export interface DagCommandBottleneck {
  readonly nodeId: string
  readonly blockedCount: number
}

export interface DagCommandRunSnapshot {
  readonly runId: string
  readonly name: string
  readonly status: string
  readonly createdAt: string
  readonly nodes: readonly DagCommandNode[]
  readonly edges: readonly DagCommandEdge[]
  readonly waves: readonly DagCommandWave[]
  readonly criticalPath: readonly string[]
  readonly bottlenecks: readonly DagCommandBottleneck[]
  // 받아들인 amend마다 항목 하나이다. 개수만 보인다. 없으면 amend하지 않은 run이다.
  readonly amendHistory?: readonly unknown[]
}

export interface DagCommandRunCounts {
  readonly total: number
  readonly completed: number
  readonly running: number
  readonly failed: number
}

export interface DagCommandRunSummary {
  readonly runId: string
  readonly name: string
  readonly parentSessionId: string
  readonly status: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly counts: DagCommandRunCounts
}

// 실제로 실행한 모델은 노드가 아니라 노드가 붙은 task 기록에 있다. 이 플러그인의 task 기록은 `display`가 없을 수 있다
// (`engine/state/record-types.ts`). 그때는 omo의 다음 값(`model`)을 쓴다.
export interface DagCommandTaskRecord {
  readonly model: string
  readonly resolved_model?: { readonly display?: string }
}

// 명령이 읽는 부분이다: 세션의 run 목록, run 하나의 snapshot, task 기록.
export interface DagCommandManager {
  list(parentSessionId: string, options?: { readonly limit?: number }): readonly DagCommandRunSummary[]
  snapshot(runId: string, parentSessionId: string): DagCommandRunSnapshot
  taskRecord(taskId: string): DagCommandTaskRecord | undefined
}

type Deps = {
  readonly manager: DagCommandManager
  readonly notify: (sessionID: string, notice: Notice) => Promise<void>
}

/** omo `ctx.ui.notify`의 자리이다. `panel`이면 TUI가 스크롤 패널로 연다. */
type Show = (message: string, type: "info" | "warning", panel?: boolean) => Promise<void>

export function registerDagCommand(command: Pick<Plugin.Context["command"], "transform">, { manager, notify }: Deps) {
  return command.transform((editor) => editor.add({
    name: "dag",
    description: "List dag runs, or show one run's wave tree. [run_id]",
    execute: ({ sessionID, prompt }) => runDagCommand(manager, prompt.text, sessionID, (message, type, panel) =>
      notify(sessionID, { variant: type, title: TITLE, message, ...(panel ? { kind: "dag" as const } : {}) })),
  }))
}

export async function runDagCommand(manager: DagCommandManager, args: string, sessionId: string, show: Show): Promise<void> {
  const runId = args
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)[0]
  if (runId === undefined) return renderList(manager, sessionId, show)
  return renderDetail(manager, runId, sessionId, show)
}

function renderList(manager: DagCommandManager, sessionId: string, show: Show): Promise<void> {
  const summaries = manager.list(sessionId, { limit: LIST_LIMIT })
  if (summaries.length === 0) return show(EMPTY_STATE, "info")
  return show(summaries.map(summaryRow).join("\n"), "info", true)
}

function summaryRow(summary: DagCommandRunSummary): string {
  const counts = summary.counts
  const tokens = [`${normalizeRendererText(counts.completed.toString())}/${counts.total} done`]
  if (counts.running > 0) tokens.push(`${counts.running} running`)
  if (counts.failed > 0) tokens.push(`${counts.failed} failed`)
  return `${normalizeRendererText(summary.name)} (${normalizeRendererText(summary.runId)}) ${normalizeRendererText(summary.status)} ${tokens.join(", ")}`
}

function renderDetail(manager: DagCommandManager, runId: string, sessionId: string, show: Show): Promise<void> {
  const snapshot = readSnapshot(manager, runId, sessionId)
  // 지운 run, 다른 세션의 run, 잘못 쓴 run id는 사용자의 실수이고 오류가 아니다.
  if (snapshot === undefined) return show(`No dag run "${normalizeRendererText(runId)}" in this session.`, "warning")
  return show(detailText(snapshot, manager).join("\n"), "info", true)
}

function readSnapshot(manager: DagCommandManager, runId: string, sessionId: string): DagCommandRunSnapshot | undefined {
  try {
    return manager.snapshot(runId, sessionId)
  } catch {
    return undefined
  }
}

function detailText(snapshot: DagCommandRunSnapshot, manager: DagCommandManager): string[] {
  const nodes = new Map(snapshot.nodes.map((node) => [node.id, node] as const))
  const critical = new Set(snapshot.criticalPath)
  const dependents = dependentsByNode(snapshot)
  const lines = [summaryHeader(snapshot)]
  const total = snapshot.waves.length
  for (const [position, wave] of snapshot.waves.entries()) {
    lines.push(`wave ${position + 1}/${total}`)
    for (const nodeId of wave.nodeIds) {
      const node = nodes.get(nodeId)
      // snapshot에 없는 노드를 가리키는 wave는 낡은 것이고 오류가 아니다. 이름만 보이고 계속한다.
      if (node === undefined) {
        lines.push(`  ${normalizeRendererText(nodeId)} missing`)
        continue
      }
      lines.push(`  ${nodeRow(node, manager, critical.has(node.id), dependents.get(node.id) ?? [])}`)
    }
  }
  if (snapshot.criticalPath.length > 0) {
    lines.push(`critical path: ${snapshot.criticalPath.map((id) => normalizeRendererText(id)).join(" -> ")}`)
  }
  for (const bottleneck of snapshot.bottlenecks) {
    lines.push(`bottleneck: ${normalizeRendererText(bottleneck.nodeId)} blocks ${bottleneck.blockedCount}`)
  }
  return lines
}

function summaryHeader(snapshot: DagCommandRunSnapshot): string {
  const amendCount = snapshot.amendHistory?.length ?? 0
  const amended = amendCount === 0 ? "" : `, amended x${amendCount}`
  return `${normalizeRendererText(snapshot.name)} (${normalizeRendererText(snapshot.runId)}) ${normalizeRendererText(snapshot.status)} ${snapshot.nodes.length} nodes, ${snapshot.waves.length} waves${amended}`
}

// 의존은 기다리는 노드의 줄에 적는다. 그래서 wave 트리가 따로 edge 목록 없이 의존 그래프 전체를 보인다.
// `dependsOn`이 기준이고, edge는 거기에 없는 것만 더한다.
function dependentsByNode(snapshot: DagCommandRunSnapshot): Map<string, string[]> {
  const dependents = new Map<string, string[]>()
  for (const node of snapshot.nodes) dependents.set(node.id, [...node.dependsOn])
  for (const edge of snapshot.edges) {
    const known = dependents.get(edge.to)
    if (known === undefined) dependents.set(edge.to, [edge.from])
    else if (!known.includes(edge.from)) known.push(edge.from)
  }
  return dependents
}

function nodeRow(
  node: DagCommandNode,
  manager: DagCommandManager,
  isCritical: boolean,
  dependsOn: readonly string[],
): string {
  const parts = [
    normalizeRendererText(node.label ?? node.id),
    normalizeRendererText(node.state),
    routeLabel(node.route),
  ]
  const model = resolvedModel(node, manager)
  if (model !== undefined) parts.push(`model:${model}`)
  if (node.attempt > 1) parts.push(`x${node.attempt}`)
  const duration = durationLabel(node)
  if (duration !== undefined) parts.push(duration)
  if (dependsOn.length > 0) parts.push(`after ${dependsOn.map((id) => normalizeRendererText(id)).join(", ")}`)
  if (isCritical) parts.push(CRITICAL_MARKER)
  if (node.error !== undefined) {
    parts.push(`error: ${normalizeRendererText(node.error.code)} ${normalizeRendererText(node.error.message)}`)
  }
  return parts.join(" ")
}

function routeLabel(route: DagCommandRoute): string {
  if (route.kind === "agent") return `agent:${normalizeRendererText(route.agent)}`
  return `category:${normalizeRendererText(route.category)}`
}

// route의 모델은 호출자가 요청한 것뿐이다. 실제로 실행한 모델은 task 기록에 있다. 그래서 노드가 기록에 닿았으면 기록이 이긴다.
function resolvedModel(node: DagCommandNode, manager: DagCommandManager): string | undefined {
  const record = node.taskId === undefined ? undefined : manager.taskRecord(node.taskId)
  const resolved =
    record?.resolved_model?.display ?? record?.model ?? (node.route.kind === "agent" ? node.route.model : undefined)
  return resolved === undefined ? undefined : normalizeRendererText(resolved)
}

// 시간은 끝난 구간에만 보인다. 실행 중인 노드는 잰 끝이 없다. 벽시계로 끝을 만들면 snapshot이 보지 않은 수를 보이게 된다.
function durationLabel(node: DagCommandNode): string | undefined {
  if (node.startedAt === undefined || node.completedAt === undefined) return undefined
  const started = Date.parse(node.startedAt)
  const completed = Date.parse(node.completedAt)
  if (!Number.isFinite(started) || !Number.isFinite(completed) || completed < started) return undefined
  return `${((completed - started) / 1000).toFixed(1)}s`
}
