import type { PluginOptions } from "@opencode/plugin"

export type Settings = {
  readonly lsp: { readonly enabled: boolean; readonly diagnostics: boolean }
  readonly disabledTools: ReadonlySet<string>
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Reads `lsp.enabled`, `lsp.diagnostics` and `disabled_tools`; a malformed value is reported and its default kept. */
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
  return { lsp: { enabled, diagnostics }, disabledTools: new Set(disabledTools) }
}
