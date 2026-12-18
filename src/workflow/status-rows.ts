// omo packages/omo-senpi/src/components/task/dag-status-row-format.ts, dag-status-paused.ts, dag-status-ui.ts
// (oh-my-openagent 26b30fd7af)에서 옮겼다. TUI footer의 workflow 줄이 쓰는 run 머리 줄이다.
// 바꾼 점(결정 Q7): omo 위젯은 살아 있는 run마다 머리 줄과 노드 줄(최대 12개)을 편집기 아래에 그린다. 여기서는 footer 한 줄이므로
// 머리 줄만 옮겼다. 노드 줄, 노드 활동, 경과 시간은 옮기지 않았다. 머리 줄의 텍스트(아이콘, 이름, 상태, stop owed,
// wave, 개수)와 멈춘 run의 상태 문구는 omo와 같다. 어떤 run을 보일지(끝나지 않은 run, snapshot을 읽지 못하면 tracking 줄)도 같다.
// 1초 갱신은 머리 줄이 사건 없이 바뀔 수 있을 때(멈춘 run이 있음, tracking 줄을 보임)만, TUI가 따라가는 세션에서만 한다(`status-feed.ts`).
import { excerptRendererText, normalizeRendererText } from "../memory/worker/renderer-text"

const LABEL_MAX = 32

// dag 도메인 계약(engine/dag/types.ts)의 구조 사본이다.
export interface DagStatusNode {
  readonly id: string
  readonly state: string
}

export interface DagStatusWave {
  readonly index: number
  readonly nodeIds: readonly string[]
}

export interface DagStatusRunSnapshot {
  readonly runId: string
  readonly name: string
  readonly status: string
  readonly nodes: readonly DagStatusNode[]
  readonly waves: readonly DagStatusWave[]
  // 복구 claim이 적고 종료 멈춤이 지우는 lease 주인이다. 살아 있는 pid를 가진 멈춘 run은 쉬는 것이 아니라 다시 시작하는 중이다.
  readonly leaseHolderPid?: number
  // 살아 있는 자식이 남은 끝난 run은 stop을 빚진다. 빚이 없으면 없다.
  readonly outstandingStop?: { readonly liveTaskIds: readonly string[] }
}

// manager 요약(engine/dag/manager.ts의 DagRunSummary)의 구조 사본이다.
export interface DagStatusRunSummary {
  readonly runId: string
  readonly status: string
  readonly createdAt: string
  readonly outstandingStop?: unknown
}

export interface DagStatusManager {
  list(parentSessionId: string): readonly DagStatusRunSummary[]
  snapshot(runId: string, parentSessionId: string): DagStatusRunSnapshot
}

const TERMINAL_NODE_STATES: ReadonlySet<string> = new Set(["completed", "failed", "cancelled", "skipped"])
const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set(["completed", "failed", "cancelled"])

const NODE_ICONS: Readonly<Record<string, string>> = {
  running: "▶",
  pending: "◌",
  scheduled: "◔",
  blocked: "⊟",
  completed: "✓",
  failed: "✗",
  skipped: "⊘",
  cancelled: "⊘",
  paused: "⏸",
}

// run의 멈춤은 일부러 중립 아이콘이다. 재개 정리 중에 ▶ 노드 옆의 ⏸는 서로 맞지 않게 읽힌다.
const PAUSED_RUN_ICON = "·"

export interface LiveRunView {
  readonly rows: string[]
  /**
   * 줄이 run 사건 없이 바뀔 수 있다. 멈춘 run의 머리 줄(`resuming`)은 lease 주인의 생존으로 바뀐다. tracking 줄은 다음에 snapshot을
   * 읽으면 바뀐다(omo `render`도 tracking 줄을 그리는 동안 다시 그린다). 이때 footer는 1초마다 다시 계산한다(omo `LIVE_REFRESH_MS`).
   */
  readonly refresh: boolean
}

/**
 * 세션의 살아 있는(끝나지 않은) run마다 머리 줄 하나이다. 멈춘 run(사용자 Stop 포함)도 살아 있는 run이다.
 * 순서는 가장 최근에 만든 run이 먼저이다(`createdAt` 내림차순, 같으면 runId). `manager.list()`는 `updatedAt` 순이므로, 그 순서를
 * 쓰면 오래된 run에 사건이 올 때 footer의 머리 줄이 그 run으로 바뀐다.
 * run이 목록에 있지만 snapshot을 읽지 못하면 비우지 않고 tracking 줄을 보인다. 비우면 일하는 run이 끝난 것처럼 보인다.
 */
export function liveRunView(manager: DagStatusManager, sessionId: string, isAlive: (pid: number) => boolean = isProcessAlive): LiveRunView {
  const live = manager.list(sessionId)
    .filter((summary) => !TERMINAL_RUN_STATUSES.has(summary.status))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0))
  // `outstandingStop` 조건은 omo 원본 형태(stop owed 머리 줄)를 따른다. 지금 manager에서는 끝난 run에만 생기고(`outstanding-stop.ts`),
  // 끝난 run은 위에서 걸렀으므로 살아 있는 run에는 생기지 않는다. 실제로 1초 갱신을 켜는 것은 멈춘 run과 tracking 줄이다.
  const refresh = live.some((summary) => summary.status === "paused" || summary.outstandingStop !== undefined)
  const rows = live.flatMap((summary) => {
    const snapshot = readSnapshot(manager, summary.runId, sessionId)
    return snapshot === undefined ? [] : [runHeaderRow(snapshot, isAlive)]
  })
  if (rows.length === 0 && live.length > 0) return { rows: [trackingRow(live.length)], refresh: true }
  return { rows, refresh }
}

export function liveRunRows(manager: DagStatusManager, sessionId: string, isAlive: (pid: number) => boolean = isProcessAlive): string[] {
  return liveRunView(manager, sessionId, isAlive).rows
}

function readSnapshot(manager: DagStatusManager, runId: string, sessionId: string): DagStatusRunSnapshot | undefined {
  try {
    return manager.snapshot(runId, sessionId)
  } catch {
    return undefined
  }
}

function trackingRow(liveCount: number): string {
  return liveCount === 1 ? "◌ tracking 1 dag run" : `◌ tracking ${liveCount} dag runs`
}

export function runHeaderRow(run: DagStatusRunSnapshot, isAlive: (pid: number) => boolean): string {
  const paused = run.status === "paused"
  const icon = paused ? PAUSED_RUN_ICON : (NODE_ICONS[run.status] ?? "○")
  const name = excerptRendererText(normalizeRendererText(run.name), LABEL_MAX)
  const status = paused ? pausedStatusText(run, isAlive) : normalizeRendererText(run.status)
  const owed = run.outstandingStop === undefined ? "" : " stop owed"
  return `${icon} ${name} ${status}${owed} ${waveLabel(run)} ${countsLabel(run)}`
}

// 우선순위는 일부러 정했다. 살아 있는 lease는 다른 프로세스가 이 run을 이미 가져가 맞추는 중이라는 뜻이다. 그때 "paused"는
// 그리는 순간 낡은 말이다. lease가 없으면, 아직 running으로 적힌 노드는 남겨진 일이다. 머리 줄은 그것을 "paused" 뒤에 숨기지 않는다.
export function pausedStatusText(run: DagStatusRunSnapshot, isAlive: (pid: number) => boolean): string {
  if (run.leaseHolderPid !== undefined && isAlive(run.leaseHolderPid)) return "resuming"
  const running = run.nodes.reduce((count, node) => count + (node.state === "running" ? 1 : 0), 0)
  return running > 0 ? `suspended · ${running} active` : "paused"
}

// signal 0은 아무것도 보내지 않고 있는지만 본다. ESRCH만 "없음"이다. EPERM은 다른 uid의 pid가 있다는 뜻이므로 살아 있는 lease이다.
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

// 지금 wave는 끝나지 않은 노드가 남은 첫 wave이다. 모두 끝난 run은 y/y이다.
function waveLabel(run: DagStatusRunSnapshot): string {
  const total = run.waves.length
  if (total === 0) return "wave 0/0"
  const states = new Map(run.nodes.map((node) => [node.id, node.state] as const))
  const openIndex = run.waves.findIndex((wave) =>
    wave.nodeIds.some((nodeId) => !TERMINAL_NODE_STATES.has(states.get(nodeId) ?? "pending")),
  )
  const current = openIndex === -1 ? total : openIndex + 1
  return `wave ${current}/${total}`
}

function countsLabel(run: DagStatusRunSnapshot): string {
  let completed = 0
  let running = 0
  let failed = 0
  for (const node of run.nodes) {
    if (node.state === "completed") completed += 1
    else if (node.state === "running") running += 1
    else if (node.state === "failed") failed += 1
  }
  const tokens = [`${completed}/${run.nodes.length} done`]
  if (running > 0) tokens.push(`${running} running`)
  if (failed > 0) tokens.push(`${failed} failed`)
  return tokens.join(", ")
}
