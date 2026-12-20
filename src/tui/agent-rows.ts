// omo packages/omo-senpi/src/components/side-panel/sections/agents.ts, sections/layout.ts, format/units.ts, data/child-output.ts
// (oh-my-openagent 26b30fd7af)에서 옮겼다. sidebar의 task 기록 칸(AGENTS)과 자식 하나를 연 카드의 줄이다. 텍스트와 기호는 omo와 같다.
// 바꾼 점: omo는 줄을 칸의 폭으로 자른다(`truncateVisible`). 여기서는 TUI의 `<text truncate>`가 자른다. 그래서 폭 인자가 없다.
// 자식의 `activity`(마지막으로 본 동작)는 omo의 task 기록에도 없으므로 옮기지 않았다.
import type { TaskChild, TaskChildStatus } from "../rpc.ts"

/** omo `PanelRow`의 색 이름이다. */
export type AgentRowColor = "text" | "muted" | "dim" | "error" | "accent"
export type AgentRow = { readonly text: string; readonly color: AgentRowColor; readonly id?: string }

/** 상태 기호이다. 모양이 상태를 말하고 색은 그것을 돕기만 한다. */
const GLYPH: Readonly<Record<TaskChildStatus, string>> = {
  queued: "◦",
  running: "●",
  resuming: "‖",
  ending: "‖",
  finished: "✓",
  failed: "✗",
  cancelled: "-",
}

const COLOR: Readonly<Record<TaskChildStatus, AgentRowColor>> = {
  queued: "dim",
  running: "text",
  resuming: "muted",
  ending: "muted",
  finished: "muted",
  failed: "error",
  cancelled: "dim",
}

/** 칸마다 같은 이름 폭이다. 값이 한 열에 선다. */
const LABEL_WIDTH = 8
/** 자식이 기록을 남기지 않았을 때 엔진이 말하는 문장이다. */
export const NO_OUTPUT_NOTICE = "(no transcript recorded for this task)"

const parked = (status: TaskChildStatus) => status === "resuming" || status === "ending"

/**
 * 위임한 자식들이다. 새것이 아래이다. 실행 중인 자식은 살아 있는 경과 시간을, 끝난 자식은 걸린 시간을 보인다.
 * 자식이 없으면 칸이 없다.
 */
export function buildAgentRows(children: readonly TaskChild[], now: number): readonly AgentRow[] {
  if (children.length === 0) return []
  const running = children.filter((child) => child.status === "running" || child.status === "queued").length
  // 붙잡힌 자식은 따로 센다. 어느 쪽에 넣어도 엔진이 일하거나 끝낸 것처럼 보인다.
  const held = children.filter((child) => parked(child.status)).length
  const done = children.length - running - held
  const summary = [running > 0 ? `${running} running` : undefined, held > 0 ? `${held} parked` : undefined, `${done} done`]
    .filter((part): part is string => part !== undefined)
    .join(" · ")
  const rows: AgentRow[] = [heading("AGENTS", summary)]
  for (const child of children) {
    const elapsed = parked(child.status) ? undefined : duration((child.finishedAt ?? now) - child.startedAt)
    const text = elapsed === undefined ? `${GLYPH[child.status]} ${child.name}` : `${GLYPH[child.status]} ${child.name}  ${elapsed}`
    rows.push({ text, color: COLOR[child.status], id: child.id })
  }
  return rows
}

/** 자식 하나의 전체이다. 칸의 줄은 좁은 폭의 요약이고, 들어가지 않은 부분은 여기에 있다. */
export function buildAgentCardRows(child: TaskChild, now: number): readonly AgentRow[] {
  const rows: AgentRow[] = [
    field("status", `${GLYPH[child.status]} ${child.status}${child.parkedReason === undefined ? "" : ` (${child.parkedReason})`}`, COLOR[child.status]),
  ]
  if (!parked(child.status)) rows.push(field("elapsed", duration((child.finishedAt ?? now) - child.startedAt)))
  if (child.parkedReason !== undefined) rows.push(field("reason", child.parkedReason, "muted"))
  if (child.category !== undefined) rows.push(field("category", child.category))
  if (child.model !== undefined) rows.push(field("model", child.model))
  if (child.host !== undefined) rows.push(field("runs", child.host, "muted"))
  if (child.turns !== undefined) rows.push(field("turns", String(child.turns), "muted"))
  if (child.tokens !== undefined) rows.push(field("tokens", compactTokens(child.tokens), "muted"))
  if (child.cost !== undefined) rows.push(field("cost", compactCost(child.cost), "muted"))
  rows.push(field("id", child.id, "dim"))
  return rows
}

/** 자식이 실제로 한 일이다. 엔진이 `task_output`을 위해 만든 텍스트를 그대로 쓰고, 줄 앞부분으로 색을 고른다. */
export function childOutputRows(text: string, truncated: boolean): readonly AgentRow[] {
  const body = text === "" ? [NO_OUTPUT_NOTICE] : text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n")
  const rows: AgentRow[] = body.map((line) => ({ text: line, color: outputColor(line) }))
  // 엔진은 읽는 양에 상한이 있다. 끝부분이 끝처럼 보이는 것보다 그것을 말하는 편이 낫다.
  if (truncated) rows.push({ text: "(earlier output elided by the task engine's transcript cap)", color: "dim" })
  return rows
}

function outputColor(line: string): AgentRowColor {
  if (line.startsWith("error") || line.startsWith("tool[error]")) return "error"
  if (line.startsWith("tool")) return "muted"
  if (line === NO_OUTPUT_NOTICE) return "dim"
  return "text"
}

function heading(name: string, summary: string): AgentRow {
  return { text: `${name}  ${summary}`, color: "accent" }
}

function field(label: string, value: string, color: AgentRowColor = "text"): AgentRow {
  return { text: `${label.slice(0, LABEL_WIDTH).padEnd(LABEL_WIDTH)}${value}`, color }
}

/** 경과 시간: `12s`, `4m30`, `2h05`. 크기마다 폭이 같다. */
export function duration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "0s"
  const totalSeconds = Math.floor(milliseconds / 1_000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return `${minutes}m${String(seconds).padStart(2, "0")}`
  const hours = Math.floor(minutes / 60)
  return `${hours}h${String(minutes % 60).padStart(2, "0")}`
}

/** `1234` -> `1.2K`, `1234567` -> `1.2M`. */
export function compactTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0"
  const rounded = Math.round(value)
  if (rounded < 1_000) return String(rounded)
  // 반올림한 경계에서 올린다: 999,999는 1000K가 아니라 1M이다.
  const thousands = trim(rounded / 1_000)
  if (Number.parseFloat(thousands) < 1_000) return `${thousands}K`
  const millions = trim(rounded / 1_000_000)
  if (Number.parseFloat(millions) < 1_000) return `${millions}M`
  return `${trim(rounded / 1_000_000_000)}B`
}

/** 10달러 아래는 센트까지, 그 위는 더 적게 보인다. */
export function compactCost(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0"
  if (value < 10) return `$${value.toFixed(2)}`
  if (value < 1_000) return `$${value.toFixed(1)}`
  return `$${Math.round(value)}`
}

function trim(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}
