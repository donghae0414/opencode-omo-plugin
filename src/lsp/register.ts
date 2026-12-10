import type { Plugin } from "@opencode/plugin"
import { LSP_TOOLS, createLspRuntime, type LspTool } from "./tools.ts"
import type { Settings } from "../options.ts"

export function enabledLspTools(settings: Settings): readonly LspTool[] {
  return settings.lsp.enabled ? LSP_TOOLS.filter((tool) => !settings.disabledTools.has(tool.name)) : []
}

export async function registerLspTools(
  tool: Pick<Plugin.Context["tool"], "transform">,
  directory: string,
  tools: readonly LspTool[],
) {
  if (!tools.length) return undefined
  const runtime = createLspRuntime(directory)
  await tool.transform((editor) => {
    for (const lsp of tools) {
      editor.add({
        name: lsp.name,
        description: lsp.description,
        input: lsp.input,
        async execute(input, { signal }) {
          // OpenCode validates the JSON Schema before execute; its Promise binding types the decoded input as unknown.
          return runtime.run(lsp, input as Record<string, unknown>, signal)
        },
      })
    }
  })
  return runtime.stop
}

/** Removes every tool named in `disabled_tools` that is registered before this plugin's transform runs. */
export async function removeDisabledTools(tool: Pick<Plugin.Context["tool"], "transform">, names: ReadonlySet<string>) {
  if (!names.size) return
  await tool.transform((editor) => {
    for (const name of names) editor.remove(name)
  })
}
