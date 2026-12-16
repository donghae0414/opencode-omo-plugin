// omo 원본 omo-senpi `components/memory/kibitzer/tools/result.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점:
// - senpi `ToolDefinition`과 TypeBox 대신 JSON Schema 매개변수와 이 파일의 도구 타입을 쓴다(precedent: `../../facts/facts-record-tool.ts`).
//   스키마는 TypeBox가 만드는 JSON Schema와 같다. opencode는 도구를 실행하기 전에 그 스키마로 인자를 검사한다
//   (`packages/core/src/tool/runtime.ts` `decodeInput`). senpi도 실행 전에 검사한다. 그래서 검사 시점이 같다.
// - 결과 모양(`content`, `details`, `isError`, `terminate`)은 omo와 같다. opencode 도구 결과로 바꾸는 것은 `../task-runtime.ts`의 도구
//   등록이 한다. opencode는 `terminate`를 모르므로 등록 코드가 그 표시를 보고 turn을 중단한다(`../sidecar-outcome.ts` `max_items`).
import { redactUrl } from "../../core/sync/redact"

import type { WakeToolBudget } from "./budget"

// The agent loop honors an inline `isError` (senpi builtin convention) and `terminate` (pi-agent-core
// early-termination hint); the result shape is kept so the registration can map both.
export interface KibitzerToolResult {
  readonly content: readonly { readonly type: "text"; readonly text: string }[]
  readonly details: undefined
  readonly isError?: boolean
  readonly terminate?: boolean
}

/** TypeBox가 만들던 것과 같은 JSON Schema 객체이다. */
export type KibitzerToolParameters = Readonly<Record<string, unknown>>

/**
 * A sidecar tool: a member-scoped tool definition whose execute is a plain closure. The third
 * parameter is the turn's AbortSignal; a tool that does not scan (everything but `grep` today)
 * simply declares the two arguments it uses.
 */
export interface KibitzerSidecarTool<TParams> {
  readonly name: string
  readonly label: string
  readonly description: string
  readonly parameters: KibitzerToolParameters
  readonly execute: (toolCallId: string, params: TParams, signal?: AbortSignal) => Promise<KibitzerToolResult>
}

/**
 * Registry element type: any sidecar tool regardless of its parameter schema. `params: never` is the
 * contravariant bottom, so every concrete closure is assignable here.
 */
export type AnyKibitzerSidecarTool = KibitzerSidecarTool<never>

export type KibitzerRejectionCode =
  | "tool_budget_exceeded"
  | "path_escape"
  | "path_traversal"
  | "path_absolute"
  | "path_separator"
  | "path_empty"
  | "system_path"
  | "not_found"
  | "not_a_file"
  | "not_committed"
  | "invalid_pattern"
  | "unsupported_operation"
  | "missing_argument"
  | "invalid_argument"

export interface KibitzerRejection {
  readonly rejected: KibitzerRejectionCode
  readonly message: string
  readonly path?: string
}

export function rejection(code: KibitzerRejectionCode, message: string, path?: string): KibitzerToolResult {
  const body: KibitzerRejection = { rejected: code, message, ...(path === undefined ? {} : { path }) }
  return { content: [{ type: "text", text: JSON.stringify(body) }], details: undefined, isError: true }
}

export function okText(text: string): KibitzerToolResult {
  return { content: [{ type: "text", text }], details: undefined }
}

export function okJson(value: unknown): KibitzerToolResult {
  return okText(JSON.stringify(value))
}

/** Redaction FIRST (a secret split by truncation would escape the pattern), then the cap. */
export function boundedText(text: string, cap: number): string {
  const redacted = redactUrl(text)
  if (redacted.length <= cap) return redacted
  return `${redacted.slice(0, cap)}\n[truncated: ${cap} of ${redacted.length} chars]`
}

/**
 * Wraps a closure so it charges the per-wake budget on entry. Exceeding the budget is a structured,
 * non-failing rejection: the lifecycle classifies the wake as `tool_budget_exceeded`, never as a
 * diagnostic failure.
 */
export function budgeted<TParams>(
  budget: () => WakeToolBudget,
  run: (params: TParams, signal?: AbortSignal) => Promise<KibitzerToolResult>,
): (toolCallId: string, params: TParams, signal?: AbortSignal) => Promise<KibitzerToolResult> {
  return async (_toolCallId, params, signal) => {
    const current = budget()
    if (!current.charge()) {
      return rejection(
        "tool_budget_exceeded",
        `The tool-call budget for this wake (${current.limit}) is exhausted; end the turn.`,
      )
    }
    return run(params, signal)
  }
}
