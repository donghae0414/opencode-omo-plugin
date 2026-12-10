// SPDX-License-Identifier: LicenseRef-SUL-1.0
// This file, unlike the MIT files of this package, is licensed under the Sustainable Use License 1.0:
// see LICENSES/SUL-1.0.md. Copyright (c) Yeongyu Kim and senpi contributors.
// Source: code-yeongyu/oh-my-openagent packages/ast-grep-mcp/src/mcp.ts (commit 3979885dd1).
// MODIFIED: native opencode tools instead of a stdio MCP server, so the JSON-RPC layer, idle timeout and parent
// watchdog are gone; the tools carry the ast_grep_ names senpi shows the model; the workdir defaults to the opencode
// location directory and a relative one resolves against it; the binary comes from the @ast-grep/cli dependency.

import { resolve } from "node:path"
import { AstGrepBinaryError, resolveAstGrepBinary } from "./binary.ts"
import { REWRITE_TOOL_DESCRIPTION, REWRITE_TOOL_NAME, executeRewrite } from "./rewrite.ts"
import { SCAN_TOOL_DESCRIPTION, SCAN_TOOL_NAME, executeScan } from "./scan.ts"
import { SEARCH_TOOL_DESCRIPTION, SEARCH_TOOL_NAME, executeSearch, searchInputSchema } from "./search.ts"

export const AST_GREP_TOOL_NAMES = [SEARCH_TOOL_NAME, REWRITE_TOOL_NAME, SCAN_TOOL_NAME] as const
export type AstGrepToolName = (typeof AST_GREP_TOOL_NAMES)[number]

const LANGUAGES = [
  "bash", "c", "cpp", "csharp", "css", "elixir", "go", "haskell", "html", "java", "javascript", "json", "kotlin", "lua",
  "nix", "php", "python", "ruby", "rust", "scala", "solidity", "swift", "typescript", "tsx", "yaml",
] as const

const STRICTNESS = ["cst", "smart", "ast", "relaxed", "signature"] as const

// The parsers bound `pattern`, `rewrite` and `inlineRules` with Buffer.byteLength (UTF-8 BYTES) while JSON Schema
// `maxLength` counts Unicode CODE POINTS, so the budget is published in the description and the parser stays
// authoritative.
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
  description: "Working directory for the sg process. Defaults to the server's cwd.",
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
  description: "Whole-call timeout budget in milliseconds (default 300000).",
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
      // Exactly one explicit rule source per call: ruleFile XOR inlineRules. The scan parser enforces it, not a
      // schema-level oneOf, because some model gateways reject JSON Schema composition keywords.
      additionalProperties: false,
    },
  },
]

export interface AstGrepToolResult {
  readonly content: string
  readonly metadata: Record<string, unknown>
}

export interface AstGrepRunOptions {
  /** The opencode location directory: the default workdir, and the base of a relative one. */
  readonly directory: string
  readonly signal?: AbortSignal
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
  { directory, signal, resolveBinary = resolveAstGrepBinary }: AstGrepRunOptions,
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
  if (name === REWRITE_TOOL_NAME) return result(await executeRewrite(input as never, sgPath, signal))
  return result(await executeScan(input, sgPath, signal))
}
