// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent packages/ast-grep-mcp/src/tools/search.ts (커밋 3979885dd1).
// 수정: import 경로를 src/ast-grep/ 안으로 평탄화했다. 도구 이름은 원본 omo 네이티브 도구와 같은 ast_grep_search이다.
// senpi는 모델에 mcp__ast_grep_search를 보여 준다.
// 주석을 한국어로 옮겼다.

// ast-grep 구조 검색.

import {
  DEFAULT_MATCHES,
  MAX_MATCHES,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  SgRunnerError,
  spawnSgRunner,
} from "./sg-runner.ts"
import { normalizeRecords, type NormalizedMatch } from "./normalize.ts"
import { validatePatternHints } from "./pattern-hints.ts"

// ---- 상수 ----

const MAX_PATTERN_BYTES = 16 * 1024
const MAX_GLOBS = 32
const MAX_PATHS = 64
const MIN_TIMEOUT_MS = 1000
const MAX_PATH_LEN = 4096
const MAX_GLOB_LEN = 1024
const MAX_SELECTOR_LEN = 128
const MAX_WORKDIR_LEN = 4096

export const SEARCH_TOOL_NAME = "ast_grep_search" as const

// 모델에 보이는 설명의 원문이다. 문구를 바꾸지 않는다.
export const SEARCH_TOOL_DESCRIPTION =
  "Search code structurally with ast-grep. The pattern is code, not regex, and must parse as one AST node in the required language; use narrow paths. `$NAME` and `$_` match one whole node, while `$$$NAME` and `$$$` match zero-or-more nodes. Names are uppercase, `$$NAME` is invalid, partial-token captures do not work, and a repeated metavariable must match identical code. Wrap non-standalone syntax and use `selector` when needed. Parse warnings mean the query failed, not that the code is absent."

// ---- 입력 스키마 ----

const LANGUAGES = [
  "bash",
  "c",
  "cpp",
  "csharp",
  "css",
  "elixir",
  "go",
  "haskell",
  "html",
  "java",
  "javascript",
  "json",
  "kotlin",
  "lua",
  "nix",
  "php",
  "python",
  "ruby",
  "rust",
  "scala",
  "solidity",
  "swift",
  "typescript",
  "tsx",
  "yaml",
] as const

// strictness enum은 정확히 [cst, smart, ast, relaxed, signature]이다. "template"은 제외한다.
const STRICTNESS = ["cst", "smart", "ast", "relaxed", "signature"] as const

export interface SearchInput {
  readonly pattern: string
  readonly language: (typeof LANGUAGES)[number]
  readonly paths: readonly string[]
  readonly workdir?: string
  readonly globs?: readonly string[]
  readonly selector?: string
  readonly strictness?: (typeof STRICTNESS)[number]
  readonly maxMatches?: number
  readonly timeoutMs?: number
  readonly includeHidden?: boolean
  readonly followSymlinks?: boolean
  readonly force?: boolean
}

type ParseError = { ok: false; error: string }
type ParseSuccess = { ok: true; value: SearchInput }
type ParseResult = ParseError | ParseSuccess

// JSON Schema의 maxLength는 UTF-16 코드 단위가 아니라 유니코드 코드 포인트를 센다.
function codePoints(value: string): number {
  let count = 0
  for (const _ of value) count++
  return count
}

export const searchInputSchema = {
  parse(input: unknown): SearchInput {
    const result = parseSearchInput(input)
    if (!result.ok) throw new Error(result.error)
    return result.value
  },
}

function parseSearchInput(input: unknown): ParseResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: "Input must be an object" }
  }
  const obj = input as Record<string, unknown>

  if (typeof obj.pattern !== "string") return { ok: false, error: "pattern must be a string" }
  if (obj.pattern.length === 0) return { ok: false, error: "pattern must be at least 1 character" }
  if (Buffer.byteLength(obj.pattern, "utf8") > MAX_PATTERN_BYTES) {
    return { ok: false, error: "pattern must be at most 16384 bytes" }
  }

  // language(필수, 표준 이름 25개의 enum)
  if (typeof obj.language !== "string" || !(LANGUAGES as readonly string[]).includes(obj.language)) {
    return { ok: false, error: `language must be one of: ${LANGUAGES.join(", ")}` }
  }

  // paths(필수, 빈 문자열이 아닌 문자열 1-64개, 각각 4096 코드 포인트 이하)
  if (!Array.isArray(obj.paths)) return { ok: false, error: "paths must be an array" }
  if (obj.paths.length < 1 || obj.paths.length > MAX_PATHS) {
    return { ok: false, error: `paths must have 1-${MAX_PATHS} entries` }
  }
  for (const p of obj.paths) {
    if (typeof p !== "string" || p.length === 0) return { ok: false, error: "each path must be a non-empty string" }
    if (codePoints(p) > MAX_PATH_LEN)
      return { ok: false, error: `each path must be at most ${MAX_PATH_LEN} characters` }
  }

  // workdir(선택, 빈 문자열이 아님, 4096 코드 포인트 이하)
  if (obj.workdir !== undefined) {
    if (typeof obj.workdir !== "string") return { ok: false, error: "workdir must be a string" }
    if (obj.workdir.length === 0) return { ok: false, error: "workdir must be at least 1 character" }
    if (codePoints(obj.workdir) > MAX_WORKDIR_LEN)
      return { ok: false, error: `workdir must be at most ${MAX_WORKDIR_LEN} characters` }
  }

  // globs(선택, 32개 이하, 각각 빈 문자열이 아니고 1024 코드 포인트 이하)
  if (obj.globs !== undefined) {
    if (!Array.isArray(obj.globs)) return { ok: false, error: "globs must be an array" }
    if (obj.globs.length > MAX_GLOBS) return { ok: false, error: `globs must have at most ${MAX_GLOBS} entries` }
    for (const g of obj.globs) {
      if (typeof g !== "string" || g.length === 0) return { ok: false, error: "each glob must be a non-empty string" }
      if (codePoints(g) > MAX_GLOB_LEN)
        return { ok: false, error: `each glob must be at most ${MAX_GLOB_LEN} characters` }
    }
  }

  // selector(선택, 빈 문자열이 아님, 128 코드 포인트 이하)
  if (obj.selector !== undefined) {
    if (typeof obj.selector !== "string") return { ok: false, error: "selector must be a string" }
    if (obj.selector.length === 0) return { ok: false, error: "selector must be at least 1 character" }
    if (codePoints(obj.selector) > MAX_SELECTOR_LEN)
      return { ok: false, error: `selector must be at most ${MAX_SELECTOR_LEN} characters` }
  }

  // strictness(선택, enum [cst, smart, ast, relaxed, signature], 기본 "smart")
  let strictness: (typeof STRICTNESS)[number] = "smart"
  if (obj.strictness !== undefined) {
    if (typeof obj.strictness !== "string" || !(STRICTNESS as readonly string[]).includes(obj.strictness)) {
      return { ok: false, error: `strictness must be one of: ${STRICTNESS.join(", ")}` }
    }
    strictness = obj.strictness as (typeof STRICTNESS)[number]
  }

  // maxMatches(선택, 정수 1-500, 기본 50)
  let maxMatches = DEFAULT_MATCHES
  if (obj.maxMatches !== undefined) {
    if (
      typeof obj.maxMatches !== "number" ||
      !Number.isInteger(obj.maxMatches) ||
      obj.maxMatches < 1 ||
      obj.maxMatches > MAX_MATCHES
    ) {
      return { ok: false, error: `maxMatches must be an integer between 1 and ${MAX_MATCHES}` }
    }
    maxMatches = obj.maxMatches
  }

  // timeoutMs(선택, 정수 1000-300000, 기본 300000)
  let timeoutMs = DEFAULT_TIMEOUT_MS
  if (obj.timeoutMs !== undefined) {
    if (
      typeof obj.timeoutMs !== "number" ||
      !Number.isInteger(obj.timeoutMs) ||
      obj.timeoutMs < MIN_TIMEOUT_MS ||
      obj.timeoutMs > MAX_TIMEOUT_MS
    ) {
      return { ok: false, error: `timeoutMs must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}` }
    }
    timeoutMs = obj.timeoutMs
  }

  // includeHidden(선택, boolean)
  if (obj.includeHidden !== undefined && typeof obj.includeHidden !== "boolean") {
    return { ok: false, error: "includeHidden must be a boolean" }
  }

  // followSymlinks(선택, boolean)
  if (obj.followSymlinks !== undefined && typeof obj.followSymlinks !== "boolean") {
    return { ok: false, error: "followSymlinks must be a boolean" }
  }

  // force(선택, boolean)
  if (obj.force !== undefined && typeof obj.force !== "boolean") {
    return { ok: false, error: "force must be a boolean" }
  }

  // additionalProperties: false. 알 수 없는 키는 거부한다.
  const known = new Set([
    "pattern",
    "language",
    "paths",
    "workdir",
    "globs",
    "selector",
    "strictness",
    "maxMatches",
    "timeoutMs",
    "includeHidden",
    "followSymlinks",
    "force",
  ])
  for (const key of Object.keys(obj)) {
    if (!known.has(key)) return { ok: false, error: `Unknown property: ${key}` }
  }

  return {
    ok: true,
    value: {
      pattern: obj.pattern,
      language: obj.language as SearchInput["language"],
      paths: obj.paths as string[],
      workdir: obj.workdir,
      globs: obj.globs as string[] | undefined,
      selector: obj.selector,
      strictness,
      maxMatches,
      timeoutMs,
      includeHidden: obj.includeHidden as boolean | undefined,
      followSymlinks: obj.followSymlinks as boolean | undefined,
      force: obj.force as boolean | undefined,
    },
  }
}

export function buildSearchArgs(input: SearchInput): string[] {
  const args: string[] = ["run", "-p", input.pattern, "--lang", input.language, "--json=stream"]

  // strictness(항상 넣는다. 기본 "smart")
  args.push("--strictness", input.strictness ?? "smart")

  // selector(선택)
  if (input.selector) args.push("--selector", input.selector)

  // globs(선택, 각각 --globs <glob>로 넣는다)
  if (input.globs) for (const glob of input.globs) args.push("--globs", glob)

  // includeHidden → --no-ignore hidden만 넣는다
  if (input.includeHidden) args.push("--no-ignore", "hidden")

  // followSymlinks → --follow
  if (input.followSymlinks) args.push("--follow")

  // paths(필수, 마지막에 넣는다)
  args.push(...input.paths)

  return args
}

export type SearchErrorCode =
  | "INVALID_ARGUMENT"
  | "BINARY_NOT_FOUND"
  | "BINARY_INVALID"
  | "UNSUPPORTED_LANGUAGE"
  | "PATTERN_HINT_REJECTED"
  | "PATTERN_PARSE_FAILED"
  | "REWRITE_UNBOUND_METAVARIABLE"
  | "REWRITE_METAVARIABLE_KIND_MISMATCH"
  | "PATH_NOT_FOUND"
  | "PATH_UNREADABLE"
  | "TIMEOUT"
  | "ABORTED"
  | "OUTPUT_TOO_LARGE"
  | "OUTPUT_PARSE_FAILED"
  | "PREVIEW_TRUNCATED"
  | "REWRITE_STALE_PREVIEW"
  | "SG_FAILED"
  | "ENCODING_ERROR"

const RETRYABLE_CODES: ReadonlySet<SearchErrorCode> = new Set<SearchErrorCode>([
  "TIMEOUT",
  "ABORTED",
  "OUTPUT_PARSE_FAILED",
  "REWRITE_STALE_PREVIEW",
])

export interface SearchSuccessPayload {
  readonly schemaVersion: 1
  readonly ok: true
  readonly kind: "search"
  readonly workdir: string
  readonly matches: NormalizedMatch[]
  readonly counts: {
    readonly returnedMatches: number
    readonly returnedFiles: number
    readonly totalMatches: number | null
    readonly totalFiles: number | null
    readonly atLeastMatches: number
  }
  readonly truncation: {
    readonly truncated: boolean
    readonly reason: "match_limit" | "output_cap" | "sg_output_truncated" | null
    readonly maxMatches: number
    readonly maxPayloadBytes: number
    readonly salvagedRecords: number
  }
  readonly warnings: string[]
  readonly durationMs: number
}

export interface SearchErrorPayload {
  readonly schemaVersion: 1
  readonly ok: false
  readonly error: {
    readonly code: SearchErrorCode
    readonly message: string
    readonly retryable: boolean
    readonly phase: "search" | "preflight"
    readonly language: string
    readonly details: {
      readonly stderr: string
      readonly hint: string
    }
  }
}

export type SearchPayload = SearchSuccessPayload | SearchErrorPayload

// ---- 패턴 파싱 실패 감지 ----

// 패턴이 잘못되었지만 파싱은 되면 sg는 stderr에 "Warning: Pattern contains an ERROR node"를 출력한다.
// 실행기의 hasSgErrorDiagnostic 검사는 "ERROR" 또는 "error:"로 시작하는 줄만 찾는다. 이 경고 줄은
// "Warning:"으로 시작하므로 그 검사는 이 경고를 찾지 못한다. 그래서 여기에서 stderr를 직접 검사한다.
const ERROR_NODE_RE = /Pattern contains an ERROR node/i

function detectPatternParseFailure(stderr: string): boolean {
  return ERROR_NODE_RE.test(stderr)
}

function makeError(
  code: SearchErrorCode,
  message: string,
  language: string,
  phase: "search" | "preflight",
  stderr: string,
  hint: string,
  durationMs: number,
): SearchErrorPayload {
  return {
    schemaVersion: 1,
    ok: false,
    error: {
      code,
      message,
      retryable: RETRYABLE_CODES.has(code),
      phase,
      language,
      details: { stderr, hint },
    },
  }
}

const LIMIT_WARNING = "Result limit reached; narrow paths or globs."

export async function executeSearch(input: SearchInput, sgPath: string, signal?: AbortSignal): Promise<SearchPayload> {
  const startedAt = performance.now()
  const workdir = input.workdir ?? process.cwd()
  const maxMatches = input.maxMatches ?? DEFAULT_MATCHES
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS

  // 사전 검사: 패턴 힌트 검증
  const validation = validatePatternHints(input.pattern, input.language, {
    force: input.force,
    paths: input.paths,
    limit: maxMatches,
  })
  if (validation.rejected) {
    const rejectHint = validation.hints.find((h) => h.severity === "always-reject" || h.severity === "reject")
    return makeError(
      (validation.code ?? "INVALID_ARGUMENT") as SearchErrorCode,
      rejectHint?.message ?? "Pattern validation failed",
      input.language,
      "preflight",
      "",
      validation.hints.map((h) => h.message).join("; "),
      Math.round(performance.now() - startedAt),
    )
  }

  // CLI 인자를 만든다.
  const args = buildSearchArgs(input)

  // 실행기로 실행한다.
  let runnerResult
  try {
    runnerResult = await spawnSgRunner({
      sgPath,
      args,
      workdir,
      maxMatches,
      timeoutMs,
      signal,
    })
  } catch (error) {
    if (error instanceof SgRunnerError) {
      return makeError(
        error.code as SearchErrorCode,
        error.message,
        input.language,
        "search",
        error.stderr,
        "",
        error.durationMs,
      )
    }
    return makeError(
      "SG_FAILED",
      error instanceof Error ? error.message : String(error),
      input.language,
      "search",
      "",
      "",
      Math.round(performance.now() - startedAt),
    )
  }

  // stderr로 패턴 파싱 실패를 검사한다(종료 코드가 0이어도 검사한다).
  if (detectPatternParseFailure(runnerResult.stderr)) {
    return makeError(
      "PATTERN_PARSE_FAILED",
      "Pattern did not parse as one " + input.language + " AST node.",
      input.language,
      "search",
      runnerResult.stderr,
      "Use a complete function, call, declaration, or wrapped context.",
      runnerResult.durationMs,
    )
  }

  // 힌트 검증의 경고를 모은다(거부하지 않는 힌트).
  const warnings = validation.hints.map((h) => h.message)

  // 레코드를 정규화한다.
  const matches = normalizeRecords(runnerResult.records, workdir)

  // 고유 파일 수를 센다.
  const fileSet = new Set(matches.map((m) => m.path))
  const returnedFiles = fileSet.size

  const truncated = runnerResult.truncated
  const reason = runnerResult.reason

  // 결과가 잘리면 totalMatches와 totalFiles는 null(알 수 없음)이다.
  // 결과가 잘리지 않으면 두 값은 반환한 개수와 같다.
  const totalMatches = truncated ? null : matches.length
  const totalFiles = truncated ? null : returnedFiles

  // match_limit 때문에 결과가 잘리면 상한 경고를 추가한다.
  if (truncated) {
    warnings.push(LIMIT_WARNING)
  }

  return {
    schemaVersion: 1,
    ok: true,
    kind: "search",
    workdir,
    matches,
    counts: {
      returnedMatches: matches.length,
      returnedFiles,
      totalMatches,
      totalFiles,
      atLeastMatches: runnerResult.atLeastMatches,
    },
    truncation: {
      truncated,
      reason,
      maxMatches,
      maxPayloadBytes: runnerResult.maxPayloadBytes,
      salvagedRecords: runnerResult.salvagedRecords,
    },
    warnings,
    durationMs: runnerResult.durationMs,
  }
}
