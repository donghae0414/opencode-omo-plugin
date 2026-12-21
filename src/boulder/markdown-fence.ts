// omo `packages/boulder-state/src/markdown-fence.ts`(oh-my-openagent 573e7885f6)를 그대로 옮겼다.
const FENCE_PATTERN = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/

export type MarkdownFence = {
  readonly marker: "`" | "~"
  readonly length: number
}

export function parseOpeningFence(line: string): MarkdownFence | null {
  const match = line.match(FENCE_PATTERN)
  const run = match?.[1]
  const info = match?.[2]
  const marker = run?.charAt(0)
  if (
    run === undefined ||
    info === undefined ||
    (marker !== "`" && marker !== "~") ||
    (marker === "`" && info.includes("`"))
  ) {
    return null
  }
  return { marker, length: run.length }
}

export function isClosingFence(line: string, fence: MarkdownFence): boolean {
  const run = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/)?.[1]
  return run?.charAt(0) === fence.marker && run.length >= fence.length
}
