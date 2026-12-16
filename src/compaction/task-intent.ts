// senpi builtin/compaction/task-intent.ts(c9c559e711)에서 옮겼다. 추출 규칙과 4,096바이트 상한은 원본과 같다.
// 수정: senpi는 앞 압축 항목의 `details.taskIntent`(schema `senpi.compaction.summary.v1`)에서 상속한다. opencode에서는 앞 압축의
// `result.metadata`가 checkpoint 메시지의 metadata로 다음 요청에 보인다. 그래서 그 metadata의 `taskIntent`를 읽는다.

const TASK_INTENT_OPEN = "<task-intent>"
const TASK_INTENT_CLOSE = "</task-intent>"
const SUMMARY_OPEN = "<summary>"
const SUMMARY_CLOSE = "</summary>"
const TASK_INTENT_BYTE_CAP = 4096

export function extractTaskIntent(responseText: string): { taskIntent?: string; summaryText: string } {
  let taskIntent: string | undefined
  let remaining = responseText

  while (true) {
    const block = findWellFormedBlock(remaining, TASK_INTENT_OPEN, TASK_INTENT_CLOSE)
    if (!block) break
    if (taskIntent === undefined) taskIntent = capUtf8Bytes(block.inner.trim(), TASK_INTENT_BYTE_CAP)
    remaining = `${remaining.slice(0, block.start)}${remaining.slice(block.end)}`
  }

  const summaryBlocks = collectWellFormedBlocks(remaining, SUMMARY_OPEN, SUMMARY_CLOSE)
  const summaryText =
    summaryBlocks.length > 0
      ? summaryBlocks
          .map((block) => block.inner.trim())
          .join("\n")
          .trim()
      : remaining.trim()

  return { ...(taskIntent === undefined ? {} : { taskIntent }), summaryText }
}

/** 앞 압축 결과의 metadata에서 task-intent를 읽는다. 없거나 비었으면 undefined이다. */
export function inheritedTaskIntent(metadata: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const taskIntent = metadata?.["taskIntent"]
  if (typeof taskIntent !== "string") return undefined
  const trimmed = taskIntent.trim()
  return trimmed ? capUtf8Bytes(trimmed, TASK_INTENT_BYTE_CAP) : undefined
}

function findWellFormedBlock(text: string, openTag: string, closeTag: string): { start: number; end: number; inner: string } | undefined {
  const start = text.indexOf(openTag)
  if (start < 0) return undefined
  const end = text.indexOf(closeTag, start + openTag.length)
  if (end < 0) return undefined
  return { start, end: end + closeTag.length, inner: text.slice(start + openTag.length, end) }
}

function collectWellFormedBlocks(text: string, openTag: string, closeTag: string): Array<{ start: number; end: number; inner: string }> {
  const blocks: Array<{ start: number; end: number; inner: string }> = []
  let searchFrom = 0
  while (searchFrom < text.length) {
    const start = text.indexOf(openTag, searchFrom)
    if (start < 0) break
    const end = text.indexOf(closeTag, start + openTag.length)
    if (end < 0) break
    blocks.push({ start, end: end + closeTag.length, inner: text.slice(start + openTag.length, end) })
    searchFrom = end + closeTag.length
  }
  return blocks
}

export function capUtf8Bytes(text: string, maxBytes: number): string {
  let bytes = 0
  let end = 0
  for (const char of text) {
    const size = Buffer.byteLength(char, "utf8")
    if (bytes + size > maxBytes) break
    bytes += size
    end += char.length
  }
  return text.slice(0, end).trim()
}
