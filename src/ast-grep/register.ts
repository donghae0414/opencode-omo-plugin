import type { Plugin } from "@opencode/plugin"
import type { Settings } from "../options.ts"
import { AST_GREP_TOOLS, runAstGrepTool, type AstGrepTool } from "./tools.ts"

/** Only this one reads without writing, so it is the only ast-grep tool the read-only explore agent may call. */
export const READ_ONLY_AST_GREP_TOOL = "ast_grep_search"

export function enabledAstGrepTools(settings: Settings): readonly AstGrepTool[] {
  return AST_GREP_TOOLS.filter((tool) => !settings.disabledTools.has(tool.name))
}

export async function registerAstGrepTools(
  tool: Pick<Plugin.Context["tool"], "transform">,
  directory: string,
  tools: readonly AstGrepTool[],
) {
  if (!tools.length) return
  await tool.transform((editor) => {
    for (const astGrep of tools) {
      editor.add({
        name: astGrep.name,
        description: astGrep.description,
        input: astGrep.input,
        async execute(input, { signal }) {
          // OpenCode validates the JSON Schema before execute; its Promise binding types the decoded input as unknown.
          return runAstGrepTool(astGrep.name, input as Record<string, unknown>, { directory, signal })
        },
      })
    }
  })
}
