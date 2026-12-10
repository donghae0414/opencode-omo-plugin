import type { Plugin } from "@opencode/plugin"
import { safeHook, type Warn } from "../hooks.ts"
import type { Settings } from "../options.ts"
import { createPostEditDiagnostics } from "./post-edit.ts"
import { LSP_TOOLS, createLspRuntime, type LspTool } from "./tools.ts"

export function enabledLspTools(settings: Settings): readonly LspTool[] {
  return settings.lsp.enabled ? LSP_TOOLS.filter((tool) => !settings.disabledTools.has(tool.name)) : []
}

/** Post-edit diagnostics run `lsp_diagnostics`, so they follow `lsp.enabled` and its `disabled_tools` entry too. */
export function postEditDiagnosticsEnabled(settings: Settings): boolean {
  return settings.lsp.enabled && settings.lsp.diagnostics && !settings.disabledTools.has("lsp_diagnostics")
}

export async function registerLspTools(
  ctx: {
    readonly tool: Pick<Plugin.Context["tool"], "transform" | "hook">
    readonly session: Pick<Plugin.Context["session"], "hook">
  },
  directory: string,
  tools: readonly LspTool[],
  { postEdit, warn }: { readonly postEdit: boolean; readonly warn: Warn },
) {
  if (!tools.length && !postEdit) return undefined
  const runtime = createLspRuntime(directory)
  if (postEdit) {
    const diagnostics = LSP_TOOLS.find((lsp) => lsp.name === "lsp_diagnostics")!
    const postEditDiagnostics = createPostEditDiagnostics(directory, (filePath) =>
      runtime.run(diagnostics, { filePath, severity: "error" }))
    await ctx.tool.hook("execute.after", safeHook(warn, postEditDiagnostics.after))
    await ctx.session.hook("compaction", safeHook(warn, ({ sessionID }) => postEditDiagnostics.reset(sessionID)))
  }
  if (!tools.length) return runtime.stop
  await ctx.tool.transform((editor) => {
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
