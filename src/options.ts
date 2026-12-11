import type { PluginOptions } from "@opencode/plugin"

export type Settings = {
  readonly lsp: { readonly enabled: boolean; readonly diagnostics: boolean }
  readonly disabledTools: ReadonlySet<string>
  /** false이면 ultrawork 키워드가 지시문을 넣지 않는다. */
  readonly ultrawork: boolean
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

/**
 * omo.jsonc의 `keyword_detector`와 같다. `disabled_keywords`는 거부 목록이고 `enabled_expansions`는 허용 목록이다.
 * 둘 중 하나로 ultrawork 키워드를 끈다.
 */
function readUltrawork(detector: unknown, report: (problem: string) => void): boolean {
  if (detector === undefined) return true
  const disabled = isRecord(detector) ? detector.disabled_keywords : undefined
  const enabled = isRecord(detector) ? detector.enabled_expansions : undefined
  if (!isRecord(detector) || (disabled !== undefined && !isStringList(disabled)) || (enabled !== undefined && !isStringList(enabled))) {
    report('option "keyword_detector" must be an object like { "disabled_keywords": ["ultrawork"] }')
    return true
  }
  if (disabled?.includes("ultrawork")) return false
  return enabled === undefined || enabled.includes("ultrawork")
}

/**
 * Reads `lsp.enabled`, `lsp.diagnostics`, `disabled_tools` and `keyword_detector`; a malformed value is reported and its
 * default kept.
 */
export function readSettings(options: PluginOptions | undefined, report: (problem: string) => void): Settings {
  const lsp = options?.lsp
  let enabled = true
  let diagnostics = true
  if (lsp !== undefined) {
    const flag = (value: unknown) => value === undefined ? true : typeof value === "boolean" ? value : undefined
    const read = isRecord(lsp) ? { enabled: flag(lsp.enabled), diagnostics: flag(lsp.diagnostics) } : undefined
    if (read?.enabled !== undefined && read.diagnostics !== undefined) {
      enabled = read.enabled
      diagnostics = read.diagnostics
    } else report('option "lsp" must be an object like { "enabled": false }')
  }
  const disabled = options?.disabled_tools
  let disabledTools: string[] = []
  if (disabled !== undefined) {
    if (Array.isArray(disabled) && disabled.every((name) => typeof name === "string")) disabledTools = disabled
    else report('option "disabled_tools" must be an array of tool names')
  }
  return {
    lsp: { enabled, diagnostics },
    disabledTools: new Set(disabledTools),
    ultrawork: readUltrawork(options?.keyword_detector, report),
  }
}
