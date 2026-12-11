// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent packages/ast-grep-mcp/src/mcp.ts (커밋 3979885dd1).
// 수정: stdio MCP 서버 대신 opencode 네이티브 도구를 등록한다. 그래서 JSON-RPC 계층, 유휴 시간 초과, 부모 프로세스 감시가 없다.
// 도구 이름은 원본 omo 네이티브 도구와 같은 ast_grep_ 이름이다. senpi는 모델에 mcp__ast_grep_ 이름을 보여 준다.
// 기본 작업 디렉터리는 opencode location 디렉터리이다.
// 상대 경로 작업 디렉터리는 그 디렉터리에서 시작한다. 바이너리는 @ast-grep/cli 의존성에서 온다. 주석을 한국어로 옮겼다.

import { resolve } from "node:path"
import { AstGrepBinaryError, resolveAstGrepBinary } from "./binary.ts"
import { REWRITE_TOOL_DESCRIPTION, REWRITE_TOOL_NAME, executeRewrite, type RewriteHooks } from "./rewrite.ts"
import { SCAN_TOOL_DESCRIPTION, SCAN_TOOL_NAME, executeScan } from "./scan.ts"
import { SEARCH_TOOL_DESCRIPTION, SEARCH_TOOL_NAME, executeSearch, searchInputSchema } from "./search.ts"

export const AST_GREP_TOOL_NAMES = [SEARCH_TOOL_NAME, REWRITE_TOOL_NAME, SCAN_TOOL_NAME] as const
export type AstGrepToolName = (typeof AST_GREP_TOOL_NAMES)[number]

const LANGUAGES = [
  "bash", "c", "cpp", "csharp", "css", "elixir", "go", "haskell", "html", "java", "javascript", "json", "kotlin", "lua",
  "nix", "php", "python", "ruby", "rust", "scala", "solidity", "swift", "typescript", "tsx", "yaml",
] as const

const STRICTNESS = ["cst", "smart", "ast", "relaxed", "signature"] as const

// 파서는 `pattern`, `rewrite`, `inlineRules`를 Buffer.byteLength(UTF-8 바이트)로 제한한다. JSON Schema의 `maxLength`는
// 유니코드 코드 포인트를 센다. 그래서 바이트 상한은 설명에 적는다. 최종 판정은 파서가 한다.
const PATTERN_BYTES_NOTE = "Max 16 KiB (16384 BYTES, UTF-8): the limit counts bytes, not characters."
const REWRITE_BYTES_NOTE = "Max 64 KiB (65536 BYTES, UTF-8): the limit counts bytes, not characters."
const INLINE_RULES_BYTES_NOTE = "Max 64 KiB (65536 BYTES, UTF-8): the limit counts bytes, not characters."

const pathsSchema = {
  type: "array",
  minItems: 1,
  maxItems: 64,
  items: { type: "string", minLength: 1, maxLength: 4096 },
  description: "Files or directories to search. Required: there is no implicit '.' default.",
}

const globsSchema = {
  type: "array",
  maxItems: 32,
  items: { type: "string", minLength: 1, maxLength: 1024 },
  description: "Optional include/exclude globs passed through to ast-grep.",
}

const workdirSchema = {
  type: "string",
  minLength: 1,
  maxLength: 4096,
  description: "Working directory for the sg process. Defaults to the session directory; a relative workdir starts there.",
}

const maxMatchesSchema = {
  type: "integer",
  minimum: 1,
  maximum: 500,
  description: "Maximum matches to return (default 50).",
}

const timeoutMsSchema = {
  type: "integer",
  minimum: 1000,
  maximum: 300000,
  description: "Timeout budget in milliseconds for ast-grep work (default 300000). Time spent waiting for a permission answer is not counted.",
}

const includeHiddenSchema = { type: "boolean", description: "Include hidden files (--no-ignore hidden)." }
const followSymlinksSchema = { type: "boolean", description: "Follow symlinks (--follow)." }
const patternSchema = { type: "string", minLength: 1, description: `ast-grep pattern: code, not regex. ${PATTERN_BYTES_NOTE}` }
const languageSchema = { type: "string", enum: [...LANGUAGES], description: "Language the pattern must parse in." }
const selectorSchema = { type: "string", minLength: 1, maxLength: 128, description: "Optional sub-node selector." }
const strictnessSchema = { type: "string", enum: [...STRICTNESS], description: "Match strictness (default smart)." }
const forceSchema = { type: "boolean", description: "Bypass non-fatal pattern hint rejections." }

export interface AstGrepTool {
  readonly name: AstGrepToolName
  readonly description: string
  readonly input: { readonly type: "object"; readonly [key: string]: unknown }
}

export const AST_GREP_TOOLS: readonly AstGrepTool[] = [
  {
    name: SEARCH_TOOL_NAME,
    description: SEARCH_TOOL_DESCRIPTION,
    input: {
      type: "object",
      properties: {
        pattern: patternSchema,
        language: languageSchema,
        paths: pathsSchema,
        workdir: workdirSchema,
        globs: globsSchema,
        selector: selectorSchema,
        strictness: strictnessSchema,
        maxMatches: maxMatchesSchema,
        timeoutMs: timeoutMsSchema,
        includeHidden: includeHiddenSchema,
        followSymlinks: followSymlinksSchema,
        force: forceSchema,
      },
      required: ["pattern", "language", "paths"],
      additionalProperties: false,
    },
  },
  {
    name: REWRITE_TOOL_NAME,
    description: REWRITE_TOOL_DESCRIPTION,
    input: {
      type: "object",
      properties: {
        pattern: patternSchema,
        rewrite: { type: "string", description: `Replacement code; empty deletes the match. ${REWRITE_BYTES_NOTE}` },
        language: languageSchema,
        paths: pathsSchema,
        workdir: workdirSchema,
        globs: globsSchema,
        selector: selectorSchema,
        strictness: strictnessSchema,
        apply: { type: "boolean", description: "Write the rewrite to disk. Default false (dry run)." },
        maxMatches: maxMatchesSchema,
        timeoutMs: timeoutMsSchema,
        includeHidden: includeHiddenSchema,
        followSymlinks: followSymlinksSchema,
        force: forceSchema,
      },
      required: ["pattern", "rewrite", "language", "paths"],
      additionalProperties: false,
    },
  },
  {
    name: SCAN_TOOL_NAME,
    description: SCAN_TOOL_DESCRIPTION,
    input: {
      type: "object",
      properties: {
        ruleFile: {
          type: "string",
          minLength: 1,
          maxLength: 4096,
          description: "Path to a YAML rule file. Mutually exclusive with inlineRules.",
        },
        inlineRules: {
          type: "string",
          minLength: 1,
          description: `Inline YAML rule text. Mutually exclusive with ruleFile. ${INLINE_RULES_BYTES_NOTE}`,
        },
        paths: pathsSchema,
        workdir: workdirSchema,
        globs: globsSchema,
        maxMatches: maxMatchesSchema,
        timeoutMs: timeoutMsSchema,
        includeHidden: includeHiddenSchema,
        followSymlinks: followSymlinksSchema,
        includeMetadata: { type: "boolean", description: "Include rule metadata in each match." },
        apply: { type: "boolean", description: "Write rule fixes to disk. Default false (dry run)." },
      },
      required: ["paths"],
      // 호출마다 명시한 규칙 소스는 정확히 하나이다(ruleFile 또는 inlineRules). 스키마의 oneOf가 아니라 scan 파서가
      // 이 규칙을 적용한다. 일부 모델 게이트웨이는 JSON Schema 조합 키워드를 거부하기 때문이다.
      additionalProperties: false,
    },
  },
]

export interface AstGrepToolResult {
  readonly content: string
  readonly metadata: Record<string, unknown>
}

export interface AstGrepRunOptions {
  /** opencode location 디렉터리. 기본 작업 디렉터리이고, 상대 경로 작업 디렉터리의 기준이다. */
  readonly directory: string
  readonly signal?: AbortSignal
  /** rewrite와 scan의 미리보기와 apply 사이에서 부른다. */
  readonly hooks?: RewriteHooks
  readonly resolveBinary?: () => string
}

type Payload = { readonly ok: boolean; readonly error?: { readonly code: string } }

function result(payload: Payload): AstGrepToolResult {
  return { content: JSON.stringify(payload), metadata: { ok: payload.ok, ...(payload.error ? { code: payload.error.code } : {}) } }
}

function preflightFailure(code: "INVALID_ARGUMENT" | "BINARY_NOT_FOUND", message: string, extra: Record<string, unknown> = {}) {
  return result({
    schemaVersion: 1,
    ok: false,
    error: { code, message, retryable: false, phase: "preflight", ...extra, details: {} },
  } as Payload)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function runAstGrepTool(
  name: AstGrepToolName,
  args: Record<string, unknown>,
  { directory, signal, hooks, resolveBinary = resolveAstGrepBinary }: AstGrepRunOptions,
): Promise<AstGrepToolResult> {
  let sgPath: string
  try {
    sgPath = resolveBinary()
  } catch (error) {
    if (!(error instanceof AstGrepBinaryError)) throw error
    return preflightFailure("BINARY_NOT_FOUND", error.message)
  }
  const input = { ...args, workdir: typeof args.workdir === "string" ? resolve(directory, args.workdir) : args.workdir ?? directory }
  if (name === SEARCH_TOOL_NAME) {
    let parsed
    try {
      parsed = searchInputSchema.parse(input)
    } catch (error) {
      return preflightFailure("INVALID_ARGUMENT", messageOf(error), {
        language: typeof args.language === "string" ? args.language : "unknown",
      })
    }
    return result(await executeSearch(parsed, sgPath, signal))
  }
  if (name === REWRITE_TOOL_NAME) return result(await executeRewrite(input as never, sgPath, signal, hooks))
  return result(await executeScan(input, sgPath, signal, hooks))
}
