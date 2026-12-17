// senpi omo-senpi `components/memory/memory-notice-spec.ts`와 `status.ts`의 `formatRelativeAge`(oh-my-openagent 7a8ffcb2d6)를
// 이식했다. 문구와 규칙은 원문 그대로이다.
// 바꾼 점:
// - senpi는 이 spec을 도구 행 자리의 notice 상자로 그린다. 이 플러그인은 같은 spec을 TUI toast로 보낸다(오너 결정 B3-Q6,
//   `worker/notice-box.ts`).
// - 실행 중의 "◌ Remembering" 줄(`memoryPendingLine`)은 옮기지 않았다. opencode는 실행 중인 도구 행을 스스로 보인다.
// - `formatRelativeAge`는 이 플러그인에 상태줄 모듈이 없어서 여기에 둔다.

import type { NoticeSpec } from "./worker/notice-box"
import { joinFields } from "./worker/entry-renderers"
import { normalizeRendererText } from "./worker/renderer-text"
import type { MemoryWriteNotice } from "./write-notice"

export const REMEMBERED_TITLE = "Remembered"
export const LET_GO_TITLE = "Let go"

/** 7일보다 오래된 consolidation은 주기가 아니라 방치로 읽는다. */
const STALE_CONSOLIDATION_MS = 7 * 24 * 60 * 60 * 1_000
/** 기본 reflection step trigger와 같다. 이 backlog이면 reflection이 늦었다. */
const UNREFLECTED_WARN_STEPS = 25
/** 이 바이트 수보다 작으면 소수 한 자리 K가 정밀도를 보인다. 크면 소수는 잡음이다. */
const DECIMAL_KB_LIMIT = 10 * 1_024

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export interface MemoryNoticeArgs {
  readonly command?: string
  readonly file_path?: string
  readonly old_path?: string
  readonly new_path?: string
}

export function rememberedTitle(detail?: string): string {
  return `● ${joinFields([REMEMBERED_TITLE, detail])}`
}

export function memoryWriteNoticeSpec(notice: MemoryWriteNotice, now: number, args: MemoryNoticeArgs = {}): NoticeSpec {
  const size = sizeLine(notice)
  const timeline = timelineLine(notice, now)
  const detail = joinFields([shortSha(notice.sha), optional(notice.identity), optional(notice.subject)])
  return {
    title: `● ${titleLine(notice, args)}`,
    tone: "accent",
    why: whyLine(notice, args),
    extra: [
      ...(size === undefined ? [] : [{ text: size, tone: "dim" as const }]),
      ...(timeline === undefined ? [] : [timeline]),
    ],
    ...(detail.length === 0 ? {} : { expandedLine: detail }),
  }
}

/** 사실을 모으지 못한 커밋된 쓰기이다. 같은 notice에서 숫자 줄만 빠진다. */
export function memoryDegradedNoticeSpec(args: MemoryNoticeArgs = {}): NoticeSpec {
  return memoryWriteNoticeSpec({ sha: "", subject: "", identity: "", affected: [], timeline: {} }, 0, args)
}

/** 거부된 쓰기이다. dim 톤의 쉬운 문장 하나이고, 엔진 원문은 펼친 줄에만 있다. */
export function memoryFailureNoticeSpec(message: string, args: MemoryNoticeArgs = {}): NoticeSpec {
  const raw = normalizeRendererText(message)
  return {
    title: args.command === "delete" ? "○ Couldn't let go" : "○ Not remembered",
    tone: "dim",
    why: friendlyFailure(raw),
    ...(raw.length === 0 ? {} : { expandedLine: raw }),
  }
}

/** "Remembered · 4th entry today". 커밋 수를 읽지 못하면 수가 빠진다. */
function titleLine(notice: MemoryWriteNotice, args: MemoryNoticeArgs): string {
  const title = args.command === "delete" ? LET_GO_TITLE : REMEMBERED_TITLE
  const entries = notice.timeline.entriesToday
  if (entries === undefined || !Number.isFinite(entries) || entries <= 0) return title
  return joinFields([title, `${ordinal(Math.floor(entries))} entry today`])
}

/** 영어 서수이다: 1st/2nd/3rd/4th, 11-13은 예외이다. */
export function ordinal(value: number): string {
  const teens = value % 100
  const suffix =
    teens >= 11 && teens <= 13
      ? "th"
      : value % 10 === 1
        ? "st"
        : value % 10 === 2
          ? "nd"
          : value % 10 === 3
            ? "rd"
            : "th"
  return `${value}${suffix}`
}

/**
 * 완전한 문장 하나이다. 삭제와 이동은 어느 경로에 무엇이 일어났는지 말한다. 파일 하나에 줄을 더하기만 했으면 늘어난 것으로
 * 읽는다("Added 47 lines"). 나머지는 바뀐 경로를 나열한다.
 */
function whyLine(notice: MemoryWriteNotice, args: MemoryNoticeArgs): string {
  const affected = notice.affected
  const only = affected.length === 1 ? affected[0] : undefined
  if (args.command === "delete") {
    const path = optional(args.file_path) ?? (only === undefined ? undefined : normalizeRendererText(only.path))
    const cleared = path === undefined ? "a memory" : lines(path, only?.deletions ?? 0)
    return `Cleared ${cleared}. One less thing to carry.`
  }
  if (args.command === "rename" && optional(args.old_path) !== undefined && optional(args.new_path) !== undefined) {
    return `Moved ${optional(args.old_path)} to ${optional(args.new_path)}.`
  }
  if (affected.length === 0) {
    const path = optional(args.file_path)
    return path === undefined ? "Saved a memory change." : `Saved ${path}.`
  }
  if (only !== undefined && only.deletions === 0 && only.insertions > 0) {
    return `Added ${only.insertions} line${only.insertions === 1 ? "" : "s"} to ${normalizeRendererText(only.path)}.`
  }
  const paths = affected.map((entry) => normalizeRendererText(entry.path)).join(", ")
  return `Updated ${affected.length} memory file${affected.length === 1 ? "" : "s"} (${paths}).`
}

function lines(path: string, count: number): string {
  return count > 0 ? `${path} (${count} line${count === 1 ? "" : "s"})` : path
}

/** 엔진의 거부를 사람의 문장으로 바꾼다. 모르는 메시지는 `memory: <command>:` 앞머리만 뺀다. */
function friendlyFailure(raw: string): string {
  const message = raw.replace(/^memory:\s*/u, "").replace(/^[a-z_]+:\s+/u, "")
  const exists = /^(?:block|destination) already exists at (.+)$/u.exec(message)
  if (exists?.[1] !== undefined) return `${exists[1]} already exists.`
  if (/^old_string was not found/u.test(message)) return "The text to replace was not in that memory."
  const readOnly = /^(.+) is read_only and cannot be modified$/u.exec(message)
  if (readOnly?.[1] !== undefined) return `${readOnly[1]} is read-only.`
  if (/made no (?:effective )?changes$/u.test(message)) return "Nothing needed to change."
  if (/^no memory identity bound/u.test(message)) return "Memory is not ready for this session yet."
  const missing = /^'([a-z_]+)' must be a non-empty string$/u.exec(message)
  if (missing?.[1] !== undefined) return `The request had no ${missing[1].replace(/_/gu, " ")}.`
  const description = descriptionFailure(message)
  if (description !== undefined) return description
  if (message.length === 0) return "Memory was left unchanged."
  const sentence = `${message.charAt(0).toUpperCase()}${message.slice(1)}`
  return /[.!?]$/u.test(sentence) ? sentence : `${sentence}.`
}

/** description 거부이다. `memory_apply_patch`는 파일 경로를 앞에 붙이므로 앞에 고정하지 않는다. */
function descriptionFailure(message: string): string | undefined {
  if (message.includes("'description' contains tool-call scaffolding"))
    return "The memory call arrived garbled, so nothing was saved."
  const tooLong = /'description' exceeds (\d+) characters \((\d+)\)/u.exec(message)
  if (tooLong?.[1] !== undefined && tooLong[2] !== undefined) {
    return `The description was ${Number(tooLong[2]).toLocaleString("en-US")} characters; the limit is ${Number(tooLong[1]).toLocaleString("en-US")}.`
  }
  if (message.includes("'description' must be a single line")) return "The description has to fit on one line."
  if (message.includes("'description' must not be empty")) return "The request had no description."
  return undefined
}

/** "system 2.0K injected · 33K total · 12 files". 트리를 읽지 못하면 줄 전체가 빠진다. */
function sizeLine(notice: MemoryWriteNotice): string | undefined {
  const size = notice.size
  if (size === undefined) return undefined
  return joinFields([
    `system ${formatBytes(size.systemBytes)} injected`,
    `${formatBytes(size.totalBytes)} total`,
    `${size.fileCount} file${size.fileCount === 1 ? "" : "s"}`,
  ])
}

/**
 * "last entry 5m ago · last consolidation 6d ago · 3 steps unreflected". consolidation이 일주일 지났거나 reflection backlog가
 * trigger 크기에 이르면 warning 톤이다. 그때 숫자는 배경이 아니라 할 일이기 때문이다.
 */
function timelineLine(
  notice: MemoryWriteNotice,
  now: number,
): { readonly text: string; readonly tone: "warning" | "dim" } | undefined {
  const timeline = notice.timeline
  const entryAge = relativeAge(timeline.previousEntryAtISO, now)
  const consolidationAge = relativeAge(timeline.lastConsolidationAtISO, now)
  const steps = timeline.unreflectedSteps
  const text = joinFields([
    entryAge === undefined ? undefined : `last entry ${entryAge}`,
    consolidationAge === undefined ? undefined : `last consolidation ${consolidationAge}`,
    steps === undefined ? undefined : `${steps} step${steps === 1 ? "" : "s"} unreflected`,
  ])
  if (text.length === 0) return undefined
  const stale = isStaleConsolidation(timeline.lastConsolidationAtISO, now)
  const backlogged = steps !== undefined && steps >= UNREFLECTED_WARN_STEPS
  return { text, tone: stale || backlogged ? "warning" : "dim" }
}

function isStaleConsolidation(iso: string | undefined, now: number): boolean {
  if (iso === undefined) return false
  const at = Date.parse(iso)
  return Number.isFinite(at) && now - at >= STALE_CONSOLIDATION_MS
}

function relativeAge(iso: string | undefined, now: number): string | undefined {
  if (iso === undefined) return undefined
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return undefined
  return formatRelativeAge(at, now) ?? undefined
}

/** senpi `status.ts`의 `formatRelativeAge`이다. */
export function formatRelativeAge(committedAt: number, now: number): string | null {
  const age = now - committedAt
  if (!Number.isFinite(age) || age < 0) return null
  if (age < MINUTE_MS) return "just now"
  if (age < HOUR_MS) return `${Math.floor(age / MINUTE_MS)}m ago`
  if (age < DAY_MS) return `${Math.floor(age / HOUR_MS)}h ago`
  return `${Math.floor(age / DAY_MS)}d ago`
}

/** 10K 아래는 소수 한 자리("2.0K"), 위는 정수("33K")이다. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0K"
  const kilobytes = bytes / 1_024
  return bytes < DECIMAL_KB_LIMIT ? `${kilobytes.toFixed(1)}K` : `${Math.round(kilobytes)}K`
}

export function shortSha(sha: string): string | undefined {
  const normalized = normalizeRendererText(sha).slice(0, 7)
  return normalized.length === 0 ? undefined : normalized
}

function optional(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const normalized = normalizeRendererText(value)
  return normalized.length === 0 ? undefined : normalized
}
