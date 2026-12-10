// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent packages/ast-grep-mcp/src/tools/rewrite.ts (커밋 3979885dd1).
// 수정: import 경로를 평탄화했다. 도구 이름은 ast_grep_rewrite이다. 사용하지 않는 입력 스키마 export를 뺐다.
// 기본 작업 디렉터리는 호출자가 정한다(OMO_AST_GREP_PROJECT_CWD는 사용하지 않는다). 미리보기 훅은 미리보기 결과를 받는다.
// 호출자는 이 훅에서 권한을 검사한다. apply 단계는 미리보기 파일만 쓴다. 훅에서 기다린 시간은 기한에 넣지 않는다.
// 주석을 한국어로 옮겼다.

// AST 기반 rewrite. 기본 동작은 미리보기이다. 메타변수 사전 검사는 필수이고 `force`로 건너뛸 수 없다.
// apply는 두 단계로 실행한다(JSON 미리보기, 그 뒤에 별도의 `--update-all` 프로세스).
// `sg`는 JSON 출력과 파일 변경을 함께 할 수 없기 때문이다.

import { resolve } from "node:path"
import { normalizeRecords, type NormalizedMatch } from "./normalize.ts"
import { validateRewriteHints } from "./pattern-hints.ts"
import {
  DEFAULT_MATCHES,
  DEFAULT_TIMEOUT_MS,
  MAX_MATCHES,
  MAX_TIMEOUT_MS,
  SgRunnerError,
  spawnSgRunner,
} from "./sg-runner.ts"

const MAX_PATTERN_BYTES = 16 * 1024
const MAX_REWRITE_BYTES = 64 * 1024
const MAX_PATHS = 64
const MAX_PATH_CHARS = 4096
const MAX_GLOBS = 32
const MAX_GLOB_CHARS = 1024
const MAX_SELECTOR_CHARS = 128
const MAX_WORKDIR_CHARS = 4096
const MIN_TIMEOUT_MS = 1_000

export const REWRITE_TOOL_NAME = "ast_grep_rewrite" as const

// 모델에 보이는 설명의 원문이다. 문구를 바꾸지 않는다.
export const REWRITE_TOOL_DESCRIPTION =
  "Preview or apply an AST-aware rewrite. The pattern follows the same metavariable rules as `search`; the replacement may only reference metavariables captured by the pattern, and an empty replacement deletes the match. Dry-run is the default. Apply uses a JSON preview followed by a separate `--update-all` process because `sg` cannot safely combine JSON output and mutation. Truncated previews are never applied, and rewrite idempotency is not guaranteed."

const APPLY_PREVIEW_WARNING =
  "Mutation counts are based on the preview pass; sg update-all does not return equivalent JSON."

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

const STRICTNESS = ["cst", "smart", "ast", "relaxed", "signature"] as const

export interface RewriteInput {
  readonly pattern: string
  readonly rewrite: string
  readonly language: (typeof LANGUAGES)[number]
  readonly paths: readonly string[]
  readonly workdir?: string
  readonly globs?: readonly string[]
  readonly selector?: string
  readonly strictness: (typeof STRICTNESS)[number]
  readonly apply: boolean
  readonly maxMatches: number
  readonly timeoutMs: number
  readonly includeHidden?: boolean
  readonly followSymlinks?: boolean
  readonly force?: boolean
}

/**
 * 길이는 UTF-16 코드 단위가 아니라 유니코드 코드 포인트로 센다.
 *
 * 계약의 문자열별 maxLength 값은 문자 수이다. 그래서 astral 문자(각각 UTF-16 단위 두 개를 차지한다)로 만든
 * 경로, glob, 선택자도 정확히 상한 길이에서 허용해야 한다. 단순한 `.length` 검사는 BMP 밖의 문자열에서
 * 사용할 수 있는 길이를 반으로 줄인다.
 *
 * 참고: `pattern`과 `rewrite`는 의도적으로 이 방법으로 세지 않는다. 계약은 이 둘을 KiB로 제한한다.
 * 그래서 이 둘은 Buffer.byteLength로 바이트 수를 센다.
 */
function codePointLength(value: string): number {
  return [...value].length
}

const KNOWN_KEYS = new Set([
  "pattern",
  "rewrite",
  "language",
  "paths",
  "workdir",
  "globs",
  "selector",
  "strictness",
  "apply",
  "maxMatches",
  "timeoutMs",
  "includeHidden",
  "followSymlinks",
  "force",
])

function parseRewriteInput(input: unknown): RewriteInput {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Input must be an object")
  }
  const obj = input as Record<string, unknown>

  for (const key of Object.keys(obj)) {
    if (!KNOWN_KEYS.has(key)) throw new Error(`Unknown property: ${key}`)
  }

  if (typeof obj.pattern !== "string" || obj.pattern.length === 0) throw new Error("pattern must be a non-empty string")
  if (Buffer.byteLength(obj.pattern, "utf8") > MAX_PATTERN_BYTES) throw new Error("pattern must be at most 16KiB")

  // rewrite 템플릿은 필수이다. 그러나 빈 문자열일 수 있다. 빈 문자열은 일치 항목을 지운다.
  if (typeof obj.rewrite !== "string") throw new Error("rewrite must be a string")
  if (Buffer.byteLength(obj.rewrite, "utf8") > MAX_REWRITE_BYTES) throw new Error("rewrite must be at most 64KiB")

  if (typeof obj.language !== "string" || !(LANGUAGES as readonly string[]).includes(obj.language)) {
    throw new Error(`language must be one of: ${LANGUAGES.join(", ")}`)
  }

  if (!Array.isArray(obj.paths)) throw new Error("paths must be an array")
  if (obj.paths.length < 1 || obj.paths.length > MAX_PATHS) throw new Error(`paths must have 1-${MAX_PATHS} entries`)
  for (const path of obj.paths) {
    if (typeof path !== "string" || path.length === 0) throw new Error("each path must be a non-empty string")
    if (codePointLength(path) > MAX_PATH_CHARS) {
      throw new Error(`each path must be at most ${MAX_PATH_CHARS} characters`)
    }
  }

  if (obj.workdir !== undefined) {
    if (typeof obj.workdir !== "string" || obj.workdir.length === 0) {
      throw new Error("workdir must be a non-empty string")
    }
    if (codePointLength(obj.workdir) > MAX_WORKDIR_CHARS) {
      throw new Error(`workdir must be at most ${MAX_WORKDIR_CHARS} characters`)
    }
  }

  if (obj.globs !== undefined) {
    if (!Array.isArray(obj.globs)) throw new Error("globs must be an array")
    if (obj.globs.length > MAX_GLOBS) throw new Error(`globs must have at most ${MAX_GLOBS} entries`)
    for (const glob of obj.globs) {
      if (typeof glob !== "string" || glob.length === 0) throw new Error("each glob must be a non-empty string")
      if (codePointLength(glob) > MAX_GLOB_CHARS) {
        throw new Error(`each glob must be at most ${MAX_GLOB_CHARS} characters`)
      }
    }
  }

  if (obj.selector !== undefined) {
    if (typeof obj.selector !== "string" || obj.selector.length === 0) {
      throw new Error("selector must be a non-empty string")
    }
    if (codePointLength(obj.selector) > MAX_SELECTOR_CHARS) {
      throw new Error(`selector must be at most ${MAX_SELECTOR_CHARS} characters`)
    }
  }

  let strictness: (typeof STRICTNESS)[number] = "smart"
  if (obj.strictness !== undefined) {
    if (typeof obj.strictness !== "string" || !(STRICTNESS as readonly string[]).includes(obj.strictness)) {
      throw new Error(`strictness must be one of: ${STRICTNESS.join(", ")}`)
    }
    strictness = obj.strictness as (typeof STRICTNESS)[number]
  }

  if (obj.apply !== undefined && typeof obj.apply !== "boolean") throw new Error("apply must be a boolean")

  let maxMatches = DEFAULT_MATCHES
  if (obj.maxMatches !== undefined) {
    if (
      typeof obj.maxMatches !== "number" ||
      !Number.isInteger(obj.maxMatches) ||
      obj.maxMatches < 1 ||
      obj.maxMatches > MAX_MATCHES
    ) {
      throw new Error(`maxMatches must be an integer between 1 and ${MAX_MATCHES}`)
    }
    maxMatches = obj.maxMatches
  }

  let timeoutMs = DEFAULT_TIMEOUT_MS
  if (obj.timeoutMs !== undefined) {
    if (
      typeof obj.timeoutMs !== "number" ||
      !Number.isInteger(obj.timeoutMs) ||
      obj.timeoutMs < MIN_TIMEOUT_MS ||
      obj.timeoutMs > MAX_TIMEOUT_MS
    ) {
      throw new Error(`timeoutMs must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}`)
    }
    timeoutMs = obj.timeoutMs
  }

  for (const flag of ["includeHidden", "followSymlinks", "force"] as const) {
    if (obj[flag] !== undefined && typeof obj[flag] !== "boolean") throw new Error(`${flag} must be a boolean`)
  }

  return {
    pattern: obj.pattern,
    rewrite: obj.rewrite,
    language: obj.language as RewriteInput["language"],
    paths: obj.paths as readonly string[],
    workdir: obj.workdir as string | undefined,
    globs: obj.globs as readonly string[] | undefined,
    selector: obj.selector as string | undefined,
    strictness,
    apply: (obj.apply as boolean | undefined) ?? false,
    maxMatches,
    timeoutMs,
    includeHidden: obj.includeHidden as boolean | undefined,
    followSymlinks: obj.followSymlinks as boolean | undefined,
    force: obj.force as boolean | undefined,
  }
}

function scopeArgs(input: RewriteInput): string[] {
  const args: string[] = ["--strictness", input.strictness]
  if (input.selector) args.push("--selector", input.selector)
  if (input.globs) for (const glob of input.globs) args.push("--globs", glob)
  if (input.includeHidden) args.push("--no-ignore", "hidden")
  if (input.followSymlinks) args.push("--follow")
  return args
}

function baseArgs(input: RewriteInput): string[] {
  return ["run", "-p", input.pattern, "-r", input.rewrite, "--lang", input.language]
}

/** 1단계: JSON 미리보기. 파일을 바꾸지 않는다. `sg`는 `--update-all`이 있을 때만 파일을 쓴다. */
export function buildRewriteArgs(input: RewriteInput): string[] {
  return [...baseArgs(input), "--json=stream", ...scopeArgs(input), ...input.paths]
}

/** 2단계: 파일 변경. `--update-all`을 쓰고 `--json`은 쓰지 않는다(두 플래그를 함께 쓰면 미리보기만 한다). */
export function buildRewriteApplyArgs(input: RewriteInput): string[] {
  return [...baseArgs(input), "--update-all", ...scopeArgs(input), ...input.paths]
}

export type RewriteErrorCode =
  | "ABORTED"
  | "ENCODING_ERROR"
  | "INVALID_ARGUMENT"
  | "OUTPUT_PARSE_FAILED"
  | "OUTPUT_TOO_LARGE"
  | "PATTERN_HINT_REJECTED"
  | "PATTERN_PARSE_FAILED"
  | "PREVIEW_TRUNCATED"
  | "REWRITE_METAVARIABLE_KIND_MISMATCH"
  | "REWRITE_STALE_PREVIEW"
  | "REWRITE_UNBOUND_METAVARIABLE"
  | "SG_FAILED"
  | "TIMEOUT"
  | "UNSUPPORTED_LANGUAGE"

export type RewritePhase = "preflight" | "preview" | "apply"

export interface RewriteMatch extends NormalizedMatch {
  readonly replacement: string
}

export interface RewriteSuccessPayload {
  readonly schemaVersion: 1
  readonly ok: true
  readonly kind: "rewrite"
  readonly workdir: string
  readonly applied: boolean
  readonly matches: readonly RewriteMatch[]
  readonly counts: { readonly plannedMatches: number; readonly plannedFiles: number }
  readonly truncation: {
    readonly truncated: boolean
    readonly reason: "match_limit" | "output_cap" | "sg_output_truncated" | null
    readonly maxMatches: number
    readonly maxPayloadBytes: number
    readonly salvagedRecords: number
  }
  readonly application: {
    readonly requested: boolean
    readonly performed: boolean
    readonly countsArePreviewBased: true
    readonly idempotencyChecked: false
    readonly secondPassExitCode: number | null
  }
  readonly warnings: readonly string[]
  readonly durationMs: number
}

export interface RewriteErrorPayload {
  readonly schemaVersion: 1
  readonly ok: false
  readonly kind: "rewrite"
  readonly error: {
    readonly code: RewriteErrorCode
    readonly message: string
    readonly retryable: boolean
    readonly phase: RewritePhase
    readonly language: string
    readonly details: { readonly stderr?: string; readonly hints?: readonly string[] }
  }
  readonly durationMs: number
}

export type RewritePayload = RewriteSuccessPayload | RewriteErrorPayload

/** 미리보기와 apply 사이의 지점. 훅이 예외를 던지면 apply를 시작하지 않는다. */
export interface RewriteHooks {
  readonly onPreviewComplete?: (preview: {
    readonly workdir: string
    readonly matches: readonly NormalizedMatch[]
  }) => void | Promise<void>
}

const RETRYABLE: ReadonlySet<RewriteErrorCode> = new Set<RewriteErrorCode>([
  "ABORTED",
  "OUTPUT_PARSE_FAILED",
  "REWRITE_STALE_PREVIEW",
  "TIMEOUT",
])

// 쿼리가 잘못되면 `sg`는 종료 코드가 0이어도 stderr에 "Warning: Pattern contains an ERROR node"를 출력한다.
// 그래서 정상 종료만으로는 패턴을 파싱했다고 확인할 수 없다.
const ERROR_NODE_RE = /Pattern contains an ERROR node/i

function failure(
  code: RewriteErrorCode,
  message: string,
  phase: RewritePhase,
  language: string,
  durationMs: number,
  details: { stderr?: string; hints?: readonly string[] } = {},
): RewriteErrorPayload {
  return {
    schemaVersion: 1,
    ok: false,
    kind: "rewrite",
    error: { code, message, retryable: RETRYABLE.has(code), phase, language, details },
    durationMs,
  }
}

function toRewriteMatches(records: readonly Record<string, unknown>[], workdir: string): RewriteMatch[] {
  return normalizeRecords(records, workdir).map((match) => ({
    ...match,
    replacement: typeof match.replacement === "string" ? match.replacement : "",
  }))
}

function preflightCode(code: string | null): RewriteErrorCode {
  switch (code) {
    case "REWRITE_UNBOUND_METAVARIABLE":
      return "REWRITE_UNBOUND_METAVARIABLE"
    case "REWRITE_CARDINALITY_MISMATCH":
      return "REWRITE_METAVARIABLE_KIND_MISMATCH"
    case "LANGUAGE_UNSUPPORTED":
      return "UNSUPPORTED_LANGUAGE"
    case "PATTERN_HINT_REJECTED":
      return "PATTERN_HINT_REJECTED"
    default:
      return "INVALID_ARGUMENT"
  }
}

export async function executeRewrite(
  rawInput: RewriteInput,
  sgPath: string,
  signal?: AbortSignal,
  hooks?: RewriteHooks,
): Promise<RewritePayload> {
  const startedAt = performance.now()
  const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt))

  let input: RewriteInput
  try {
    input = parseRewriteInput(rawInput)
  } catch (error) {
    return failure(
      "INVALID_ARGUMENT",
      error instanceof Error ? error.message : String(error),
      "preflight",
      typeof (rawInput as { language?: unknown })?.language === "string"
        ? (rawInput as { language: string }).language
        : "unknown",
      elapsed(),
    )
  }

  const workdir = input.workdir ?? process.cwd()

  // 사전 검사. validateRewriteHints는 바인딩되지 않은 메타변수와 개수 불일치를 항상 거부한다.
  // 그래서 이 오류가 있으면 `force`가 있어도 프로세스를 시작하지 않는다.
  const validation = validateRewriteHints(input.pattern, input.rewrite, input.language, {
    force: input.force,
    paths: input.paths,
    limit: input.maxMatches,
  })
  if (validation.rejected) {
    const blocking = validation.hints.find((hint) => hint.severity === "always-reject" || hint.severity === "reject")
    return failure(
      preflightCode(validation.code),
      blocking?.message ?? "Rewrite preflight rejected the request.",
      "preflight",
      input.language,
      elapsed(),
      { hints: validation.hints.map((hint) => hint.message) },
    )
  }
  const warnings = validation.hints.map((hint) => hint.message)

  // 1단계: JSON 미리보기.
  let preview: Awaited<ReturnType<typeof spawnSgRunner>>
  try {
    preview = await spawnSgRunner({
      sgPath,
      args: buildRewriteArgs(input),
      workdir,
      maxMatches: input.maxMatches,
      timeoutMs: input.timeoutMs,
      signal,
    })
  } catch (error) {
    if (error instanceof SgRunnerError) {
      return failure(error.code as RewriteErrorCode, error.message, "preview", input.language, error.durationMs, {
        stderr: error.stderr,
      })
    }
    return failure(
      "SG_FAILED",
      error instanceof Error ? error.message : String(error),
      "preview",
      input.language,
      elapsed(),
    )
  }

  if (ERROR_NODE_RE.test(preview.stderr)) {
    return failure(
      "PATTERN_PARSE_FAILED",
      "ast-grep reported an ERROR node while parsing the pattern; the query failed rather than finding nothing.",
      "preview",
      input.language,
      elapsed(),
      { stderr: preview.stderr },
    )
  }

  const matches = toRewriteMatches(preview.records, workdir)
  const truncation = {
    truncated: preview.truncated,
    reason: preview.reason,
    maxMatches: input.maxMatches,
    maxPayloadBytes: preview.maxPayloadBytes,
    salvagedRecords: preview.salvagedRecords,
  } as const
  const counts = {
    plannedMatches: matches.length,
    plannedFiles: new Set(matches.map((match) => match.path)).size,
  } as const

  const dryRun = (secondPassExitCode: number | null, extraWarnings: readonly string[] = []): RewriteSuccessPayload => ({
    schemaVersion: 1,
    ok: true,
    kind: "rewrite",
    workdir,
    applied: false,
    matches,
    counts,
    truncation,
    application: {
      requested: input.apply,
      performed: false,
      countsArePreviewBased: true,
      idempotencyChecked: false,
      secondPassExitCode,
    },
    warnings: [...warnings, ...extraWarnings],
    durationMs: elapsed(),
  })

  if (!input.apply) return dryRun(null)

  // apply 조건. 파일을 바꾸는 프로세스를 시작하기 전에 모든 조건이 참이어야 한다.
  if (truncation.truncated) {
    return failure(
      "PREVIEW_TRUNCATED",
      `Preview exceeded maxMatches=${input.maxMatches} or was only partially salvaged; a truncated preview is never applied. Narrow paths or globs, then retry.`,
      "preview",
      input.language,
      elapsed(),
      { stderr: preview.stderr },
    )
  }
  if (matches.length === 0) {
    return dryRun(null, ["Nothing to apply: the preview found no matches."])
  }
  const hookStartedAt = performance.now()
  await hooks?.onPreviewComplete?.({ workdir, matches })
  const hookMs = performance.now() - hookStartedAt

  // 남은 시간은 여기에서, 앞의 모든 await 뒤에 다시 계산한다. 그래서 미리보기, 정규화, 준비 구간에서 사용한 시간도
  // 전체 호출의 기한에 포함된다. 더 일찍 계산하면 준비 구간이 느릴 때 파일 변경이 호출자가 요청한 기한을
  // 넘을 수 있다. 훅에서 기다린 시간은 기한에 넣지 않는다. 훅은 사용자의 권한 응답을 기다릴 수 있다. 그 시간은
  // ast-grep의 작업 시간이 아니다.
  const remainingBudgetMs = Math.round(input.timeoutMs - elapsed() + hookMs)
  if (remainingBudgetMs <= 0) {
    return failure(
      "TIMEOUT",
      "The tool deadline expired before the mutation pass could start; nothing was modified.",
      "apply",
      input.language,
      elapsed(),
      { stderr: preview.stderr },
    )
  }

  // 2단계: 파일 변경. --json은 쓰지 않는다. `--update-all --json`은 파일을 쓰지 않고 미리보기만 한다.
  // 경로는 input.paths가 아니라 미리보기 파일 목록이다. 훅은 이 목록으로 권한을 검사한다. 두 단계 사이에
  // 일치하는 파일이 새로 생겨도 그 파일은 쓰지 않는다. 절대 경로를 쓰므로 `-`로 시작하는 파일 이름도 옵션이 되지 않는다.
  const previewFiles = [...new Set(matches.map((match) => resolve(workdir, match.path)))]
  let applyExitCode: number | null
  let applyStderr = ""
  try {
    const applied = await spawnSgRunner({
      sgPath,
      args: buildRewriteApplyArgs({ ...input, paths: previewFiles }),
      workdir,
      maxMatches: input.maxMatches,
      timeoutMs: remainingBudgetMs,
      signal,
    })
    applyExitCode = applied.exitCode
    applyStderr = applied.stderr
  } catch (error) {
    if (error instanceof SgRunnerError) {
      return failure(error.code as RewriteErrorCode, error.message, "apply", input.language, elapsed(), {
        stderr: error.stderr,
      })
    }
    return failure(
      "SG_FAILED",
      error instanceof Error ? error.message : String(error),
      "apply",
      input.language,
      elapsed(),
    )
  }

  // 미리보기가 비어 있지 않은데 변경 단계가 1로 종료하면, `sg`가 그 일치 항목을 더 이상 찾지 못한 것이다.
  // 두 단계 사이에 파일 트리가 바뀌었다. 이때는 성공으로 보고하지 않는다.
  if (applyExitCode === 1) {
    return failure(
      "REWRITE_STALE_PREVIEW",
      "The preview found matches but the mutation pass found none; the files or search scope changed between passes. Re-run the preview before applying.",
      "apply",
      input.language,
      elapsed(),
      { stderr: applyStderr },
    )
  }

  return {
    schemaVersion: 1,
    ok: true,
    kind: "rewrite",
    workdir,
    applied: true,
    matches,
    counts,
    truncation,
    application: {
      requested: true,
      performed: true,
      countsArePreviewBased: true,
      idempotencyChecked: false,
      secondPassExitCode: applyExitCode,
    },
    warnings: [...warnings, APPLY_PREVIEW_WARNING],
    durationMs: elapsed(),
  }
}
