import type { Plugin } from "@opencode/plugin"
import type { Settings } from "../options.ts"
import { AST_GREP_TOOLS, runAstGrepTool, type AstGrepTool } from "./tools.ts"

/** 이 도구만 파일을 쓰지 않는다. 그래서 읽기 전용 explore 에이전트는 ast-grep 도구 중 이 도구만 호출할 수 있다. */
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
          // OpenCode는 execute 전에 JSON Schema를 검증한다. Promise 바인딩은 디코딩한 입력의 타입을 unknown으로 둔다.
          return runAstGrepTool(astGrep.name, input as Record<string, unknown>, { directory, signal })
        },
      })
    }
  })
}
