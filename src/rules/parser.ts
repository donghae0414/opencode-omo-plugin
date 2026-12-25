// senpi builtin/rules/rules/parser.ts(fd94da8ccd)에서 옮겼다. 규칙은 원본과 같다. 오류 클래스는 이 파일 안에 둔다.
import type { ParsedRule, RuleFrontmatter } from "./types.ts"

const FRONTMATTER_OPENING = "---\n"
const FRONTMATTER_OPENING_CRLF = "---\r\n"

class RuleFrontmatterParseError extends Error {
  override readonly name = "RuleFrontmatterParseError"
}

/** 규칙 markdown을 읽고 지원하는 YAML frontmatter 부분집합(`description`, `alwaysApply`, `globs`·`paths`·`applyTo`)을 꺼낸다. */
export function parseRule(content: string): ParsedRule {
  const normalized = content.startsWith("\uFEFF") ? content.slice(1) : content
  const openingLength = normalized.startsWith(FRONTMATTER_OPENING_CRLF)
    ? FRONTMATTER_OPENING_CRLF.length
    : normalized.startsWith(FRONTMATTER_OPENING) ? FRONTMATTER_OPENING.length : 0
  if (openingLength === 0) return { frontmatter: {}, body: normalized }
  const closing = findClosingDelimiter(normalized, openingLength)
  if (closing === null) return { frontmatter: {}, body: normalized, diagnostic: "Missing closing frontmatter delimiter" }
  try {
    return { frontmatter: parseYamlFrontmatter(normalized.slice(openingLength, closing.start)), body: normalized.slice(closing.bodyStart) }
  } catch (error) {
    if (!(error instanceof RuleFrontmatterParseError)) throw error
    return { frontmatter: {}, body: normalized, diagnostic: `Malformed frontmatter: ${error.message}` }
  }
}

function findClosingDelimiter(content: string, openingLength: number): { start: number; bodyStart: number } | null {
  let lineStart = openingLength
  while (lineStart <= content.length) {
    const nextNewline = content.indexOf("\n", lineStart)
    const lineEnd = nextNewline === -1 ? content.length : nextNewline
    if (content.slice(lineStart, lineEnd).replace(/\r$/, "") === "---")
      return { start: lineStart, bodyStart: nextNewline === -1 ? content.length : nextNewline + 1 }
    if (nextNewline === -1) break
    lineStart = nextNewline + 1
  }
  return null
}

function parseYamlFrontmatter(yamlContent: string): RuleFrontmatter {
  const lines = yamlContent.replace(/\r\n/g, "\n").split("\n")
  const frontmatter: RuleFrontmatter = {}
  const globs: string[] = []
  let index = 0
  while (index < lines.length) {
    const line = stripComment(lines[index]!).trim()
    if (line.length === 0) {
      index += 1
      continue
    }
    const colon = line.indexOf(":")
    if (colon === -1) throw new RuleFrontmatterParseError(`Expected key-value pair on line ${index + 1}`)
    const key = line.slice(0, colon).trim()
    const rawValue = line.slice(colon + 1).trim()
    if (key === "globs" || key === "paths" || key === "applyTo") {
      const parsed = parseGlobValue(rawValue, lines, index)
      for (const glob of parsed.values) if (!globs.includes(glob)) globs.push(glob)
      index += parsed.consumed
      continue
    }
    if (key === "description") frontmatter.description = parseStringValue(rawValue)
    if (key === "alwaysApply") frontmatter.alwaysApply = parseBooleanValue(rawValue, index + 1)
    index += 1
  }
  if (globs.length === 1) frontmatter.globs = globs[0]
  if (globs.length > 1) frontmatter.globs = globs
  return frontmatter
}

function parseBooleanValue(value: string, lineNumber: number): boolean {
  if (value === "true") return true
  if (value === "false") return false
  throw new RuleFrontmatterParseError(`Expected boolean on line ${lineNumber}`)
}

function parseGlobValue(rawValue: string, lines: readonly string[], lineIndex: number): { values: string[]; consumed: number } {
  if (rawValue.startsWith("[")) return { values: parseInlineArray(rawValue), consumed: 1 }
  if (rawValue.length === 0) return parseMultilineArray(lines, lineIndex)
  const value = parseStringValue(rawValue)
  return { values: value.includes(",") ? value.split(",").map((item) => item.trim()).filter(Boolean) : [value], consumed: 1 }
}

function parseMultilineArray(lines: readonly string[], lineIndex: number): { values: string[]; consumed: number } {
  const values: string[] = []
  let consumed = 1
  for (const rawLine of lines.slice(lineIndex + 1)) {
    const line = stripComment(rawLine)
    if (line.trim().length === 0) {
      consumed += 1
      continue
    }
    const item = line.match(/^\s+-\s*(.*)$/)
    if (item === null) break
    values.push(parseStringValue(item[1] ?? ""))
    consumed += 1
  }
  return { values: values.filter(Boolean), consumed }
}

function parseInlineArray(value: string): string[] {
  const closing = scanQuoted(value, "]")
  if (closing < 0) throw new RuleFrontmatterParseError("Unclosed inline array")
  if (value.slice(closing + 1).trim().length > 0) throw new RuleFrontmatterParseError("Unexpected content after inline array")
  const content = value.slice(1, closing).trim()
  return content.length === 0 ? [] : splitCommaSeparated(content).map(parseStringValue).filter(Boolean)
}

/**
 * 따옴표 밖에서 처음 나오는 `target`의 위치이다. 없으면 -1, 끝까지 닫지 않은 따옴표가 있으면 -2이다.
 * 따옴표 안의 `\`는 다음 글자를 escape한다.
 */
function scanQuoted(value: string, target: string): number {
  let quote: string | null = null
  let escaped = false
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!
    if (escaped) {
      escaped = false
      continue
    }
    if (quote !== null && character === "\\") {
      escaped = true
      continue
    }
    if (character === '"' || character === "'") {
      if (quote === null) quote = character
      else if (quote === character) quote = null
      continue
    }
    if (quote === null && character === target) return index
  }
  return quote === null ? -1 : -2
}

function splitCommaSeparated(value: string): string[] {
  const values: string[] = []
  let rest = value
  while (true) {
    const comma = scanQuoted(rest, ",")
    if (comma === -2) throw new RuleFrontmatterParseError("Unclosed quoted value")
    if (comma === -1) break
    values.push(rest.slice(0, comma).trim())
    rest = rest.slice(comma + 1)
  }
  values.push(rest.trim())
  return values.filter(Boolean)
}

function parseStringValue(value: string): string {
  if (value.length === 0) return ""
  if (value.startsWith('"')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new RuleFrontmatterParseError("Invalid JSON-quoted string")
    }
    if (typeof parsed !== "string") throw new RuleFrontmatterParseError("Expected JSON-quoted string")
    return parsed
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1)
  if (value.startsWith("'")) throw new RuleFrontmatterParseError("Unclosed quoted value")
  return value
}

function stripComment(line: string): string {
  const hash = scanQuoted(line, "#")
  return hash < 0 ? line : line.slice(0, hash)
}
