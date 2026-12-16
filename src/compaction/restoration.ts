// senpi builtin/compaction/restoration-tracker.ts(c9c559e711)에서 옮겼다. 항목 모양(파일은 `path (read, write, edit)`, skill은
// 이름), 우선순위, 상한(10개, 하나 5,000, 합 50,000 토큰, 창의 15%), 예산 계산, 남긴 꼬리에 이미 있는 항목 빼기, 내용 문구는 원본과 같다.
// 수정(오너 결정 Q7):
// - senpi는 `tool_call`(실행 전)에서 기록한다. 이 플러그인은 도구 `execute.after`의 성공한 호출만 기록한다.
// - opencode 도구 이름과 입력: `read`·`write`·`edit`의 `path`, `patch`의 `patchText`(senpi `apply_patch`의 `input`), `skill`의 `id`
//   (senpi `skill`·`load_skill`의 `name`·`skillName`).
// - senpi는 받아들인 압축 뒤 다음 `before_agent_start`에서 숨은 custom 메시지로 넣는다. 이 플러그인은 다음 사용자 입력의 `prompt`
//   훅이 꺼내 그 메시지 metadata에 두고, `context` 훅이 그 메시지 바로 뒤에 숨은 사용자 메시지로 넣는다(`memory/notice.ts`와 같은 길).
import { parsePatchEdits } from "../comment-checker/runner.ts"
import { estimateTextTokens } from "./messages.ts"

export const RESTORATION_MARK = "compaction.post-compact-restoration"
const MAX_ITEMS = 10
const MAX_TOKENS_PER_ITEM = 5000
const MAX_TOTAL_TOKENS = 50_000
const CONTEXT_RATIO = 0.15

type ItemType = "file" | "skill"
type FileOperation = "read" | "write" | "edit"

interface RestorationItem {
  readonly content: string
  readonly label: string
  readonly priority: number
  readonly tokens: number
  readonly type: ItemType
}

export interface RestorationTracker {
  readonly items: Map<string, RestorationItem>
  readonly restoredLabels: Set<string>
  pending: { readonly content: string; readonly labels: readonly string[] } | undefined
}

export function createRestorationTracker(): RestorationTracker {
  return { items: new Map(), restoredLabels: new Set(), pending: undefined }
}

export function trackToolCall(state: RestorationTracker, tool: string, input: unknown): void {
  const args = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}
  switch (tool) {
    case "read":
    case "write":
    case "edit":
      if (typeof args.path === "string" && args.path.length > 0) trackFile(state, args.path, tool)
      return
    case "patch":
      if (typeof args.patchText !== "string") return
      for (const edit of parsePatchEdits(args.patchText)) if (edit.filePath.length > 0) trackFile(state, edit.filePath, "edit")
      return
    case "skill":
      if (typeof args.id === "string" && args.id.length > 0)
        state.items.set(args.id, { content: args.id, label: args.id, priority: 80, tokens: estimateTextTokens(args.id), type: "skill" })
  }
}

/**
 * 받아들인 압축 뒤의 다음 요청에 넣을 내용을 준비한다. `keptText`는 남긴 꼬리의 텍스트이다(그 안에 있는 항목은 뺀다).
 * 넣을 것이 없으면 대기 내용을 비운다.
 */
export function preparePendingPayload(state: RestorationTracker, options: {
  readonly reason: string
  readonly compactionID: string
  readonly contextWindow: number
  readonly usageTokens: number
  readonly reserveTokens: number
  readonly keptText: string
}): void {
  const budget = Math.floor(Math.min(MAX_TOTAL_TOKENS, Math.floor(Math.max(0, options.contextWindow) * CONTEXT_RATIO),
    Math.max(0, options.contextWindow - Math.max(0, options.usageTokens) - options.reserveTokens)))
  if (budget <= 0) {
    state.pending = undefined
    return
  }
  if (options.keptText.length > 0) for (const label of state.items.keys()) if (options.keptText.includes(label)) state.items.delete(label)
  const selected = selectItems(state, budget)
  state.pending = selected.length === 0 ? undefined : { content: buildContent(options, selected), labels: selected.map((item) => item.label) }
}

/** 대기 내용을 꺼내고 비운다. 꺼낸 항목은 다시 넣지 않는다. */
export function consumePendingPayload(state: RestorationTracker): string | undefined {
  const pending = state.pending
  state.pending = undefined
  if (pending === undefined) return undefined
  for (const label of pending.labels) state.restoredLabels.add(label)
  return pending.content
}

function trackFile(state: RestorationTracker, path: string, operation: FileOperation): void {
  const operations = new Set<FileOperation>(parseFileOperations(state.items.get(path)?.content))
  operations.add(operation)
  const content = `${path} (${(["read", "write", "edit"] as const).filter((item) => operations.has(item)).join(", ")})`
  state.items.set(path, {
    content, label: path, priority: operation === "read" && operations.size === 1 ? 50 : 100, tokens: estimateTextTokens(content), type: "file",
  })
}

function selectItems(state: RestorationTracker, budget: number): RestorationItem[] {
  const candidates = [...state.items.values()]
    .filter((item) => !state.restoredLabels.has(item.label))
    .map(truncateItem)
    .sort((left, right) => right.priority - left.priority || left.tokens - right.tokens || left.label.localeCompare(right.label))
  const selected: RestorationItem[] = []
  let total = 0
  for (const item of candidates) {
    if (selected.length >= MAX_ITEMS) break
    if (total + item.tokens > budget) continue
    selected.push(item)
    total += item.tokens
  }
  return selected
}

function buildContent(options: { readonly reason: string; readonly compactionID: string }, items: readonly RestorationItem[]): string {
  const files = items.filter((item) => item.type === "file")
  const skills = items.filter((item) => item.type === "skill")
  const lines = [
    "[Restored context after compaction - files and skills from before compaction]",
    `reason: ${options.reason}`,
    `compactionEntryId: ${options.compactionID}`,
    "",
  ]
  if (files.length > 0) lines.push("<restored-files>", ...files.map((file) => `<file label="${escapeXmlAttribute(file.label)}">${file.content}</file>`), "</restored-files>", "")
  if (skills.length > 0) lines.push("<restored-skills>", ...skills.map((skill) => `<skill label="${escapeXmlAttribute(skill.label)}">${skill.content}</skill>`), "</restored-skills>", "")
  return lines.join("\n")
}

function truncateItem(item: RestorationItem): RestorationItem {
  if (item.tokens <= MAX_TOKENS_PER_ITEM) return item
  const notice = "[... truncated]"
  const target = Math.max(0, MAX_TOKENS_PER_ITEM - estimateTextTokens(notice) - 1)
  let low = 0
  let high = item.content.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (estimateTextTokens(item.content.slice(0, mid)) <= target) low = mid
    else high = mid - 1
  }
  const body = target <= 0 ? "" : item.content.slice(0, low).trimEnd()
  const content = body.length > 0 ? `${body}\n${notice}` : notice
  return { ...item, content, tokens: estimateTextTokens(content) }
}

function parseFileOperations(content: string | undefined): FileOperation[] {
  if (!content) return []
  const open = content.lastIndexOf("(")
  const close = content.lastIndexOf(")")
  if (open === -1 || close === -1 || close <= open) return []
  return content.slice(open + 1, close).split(",").map((operation) => operation.trim())
    .filter((operation): operation is FileOperation => operation === "read" || operation === "write" || operation === "edit")
}

function escapeXmlAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}
