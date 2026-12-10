import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { Plugin } from "@opencode/plugin"
import type { Settings } from "../options.ts"
import type { RewriteHooks } from "./rewrite.ts"
import { AST_GREP_TOOLS, runAstGrepTool, type AstGrepTool } from "./tools.ts"

/** 이 도구만 파일을 쓰지 않는다. 그래서 읽기 전용 explore 에이전트는 ast-grep 도구 중 이 도구만 호출할 수 있다. */
export const READ_ONLY_AST_GREP_TOOL = "ast_grep_search"

type Permission = Pick<Plugin.Context["permission"], "assert">
type Caller = { readonly sessionID: string; readonly agent: string; readonly messageID: string; readonly id: string }
type Preview = Parameters<NonNullable<RewriteHooks["onPreviewComplete"]>>[0]

export function enabledAstGrepTools(settings: Settings): readonly AstGrepTool[] {
  return AST_GREP_TOOLS.filter((tool) => !settings.disabledTools.has(tool.name))
}

/**
 * apply 전에 opencode 쓰기 도구와 같은 권한을 검사한다. location 디렉터리 밖의 파일은 먼저 external_directory를 검사한다.
 * 리소스 형식은 opencode FileAccess와 같다. 안쪽 파일은 location 상대 경로, 바깥 파일은 절대 경로, 바깥 디렉터리는 `<dir>/*`이다.
 * 거부되면 assert가 예외를 던진다. 그래서 apply 단계는 시작하지 않는다.
 */
async function assertEdit(permission: Permission, caller: Caller, tool: string, directory: string, preview: Preview) {
  const files = [...new Set(preview.matches.map((match) => resolve(preview.workdir, match.path)))]
  const inside = (file: string) => {
    const path = relative(directory, file)
    return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)
  }
  const invocation = {
    sessionID: caller.sessionID,
    agent: caller.agent,
    source: { type: "tool" as const, messageID: caller.messageID, id: caller.id },
  }
  const external = [...new Set(files.filter((file) => !inside(file)).map((file) => join(dirname(file), "*")))]
  if (external.length) await permission.assert({ ...invocation, action: "external_directory", resources: external })
  await permission.assert({
    ...invocation,
    action: "edit",
    resources: files.map((file) => (inside(file) ? relative(directory, file) : file)),
    metadata: { tool },
  })
}

export async function registerAstGrepTools(
  tool: Pick<Plugin.Context["tool"], "transform">,
  permission: Permission,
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
        async execute(input, context) {
          // OpenCode는 execute 전에 JSON Schema를 검증한다. Promise 바인딩은 디코딩한 입력의 타입을 unknown으로 둔다.
          return runAstGrepTool(astGrep.name, input as Record<string, unknown>, {
            directory,
            signal: context.signal,
            hooks: { onPreviewComplete: (preview) => assertEdit(permission, context, astGrep.name, directory, preview) },
          })
        },
      })
    }
  })
}
