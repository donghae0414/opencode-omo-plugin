import type { PluginOptions } from "@opencode/plugin"

export type Settings = {
  readonly lsp: { readonly enabled: boolean }
  readonly disabledTools: ReadonlySet<string>
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Reads `lsp.enabled` and `disabled_tools`; a malformed value is reported and its default kept. */
export function readSettings(options: PluginOptions | undefined, report: (problem: string) => void): Settings {
  const lsp = options?.lsp
  let enabled = true
  if (lsp !== undefined) {
    if (isRecord(lsp) && (lsp.enabled === undefined || typeof lsp.enabled === "boolean")) enabled = lsp.enabled ?? true
    else report('option "lsp" must be an object like { "enabled": false }')
  }
  const disabled = options?.disabled_tools
  let disabledTools: string[] = []
  if (disabled !== undefined) {
    if (Array.isArray(disabled) && disabled.every((name) => typeof name === "string")) disabledTools = disabled
    else report('option "disabled_tools" must be an array of tool names')
  }
  return { lsp: { enabled }, disabledTools: new Set(disabledTools) }
}
