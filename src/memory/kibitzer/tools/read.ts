// omo 원본 omo-senpi `components/memory/kibitzer/tools/read.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점: TypeBox 대신 TypeBox가 만드는 것과 같은 JSON Schema 리터럴과 명시한 매개변수 타입을 쓴다(`./result.ts` 머리 주석).
import { readFile, stat } from "../../core/fs/resilient"

import type { WakeToolBudget } from "./budget"
import type { KibitzerToolCaps } from "./caps"
import { resolveWorkspacePath } from "./path-safety"
import { boundedText, budgeted, okText, rejection, type KibitzerSidecarTool } from "./result"

export const KIBITZER_READ_TOOL_NAME = "read"

export const KibitzerReadParams = {
  type: "object",
  required: ["path"],
  properties: {
    path: { type: "string", description: "File path relative to the workspace root." },
    offset: { type: "integer", minimum: 1, description: "1-based first line to return; defaults to 1." },
    limit: { type: "integer", minimum: 1, description: "Maximum number of lines to return." },
  },
  additionalProperties: false,
} as const

export interface KibitzerReadArgs {
  readonly path: string
  readonly offset?: number
  readonly limit?: number
}

export interface KibitzerReadToolInput {
  readonly workspaceRoot: string
  readonly caps: KibitzerToolCaps
  readonly budget: () => WakeToolBudget
}

export function createKibitzerReadTool(input: KibitzerReadToolInput): KibitzerSidecarTool<KibitzerReadArgs> {
  return {
    name: KIBITZER_READ_TOOL_NAME,
    label: "Kibitzer read",
    description: `Read a workspace file (bounded to ${input.caps.readChars} characters; secrets are redacted).`,
    parameters: KibitzerReadParams,
    execute: budgeted(input.budget, async (params: KibitzerReadArgs) => {
      const resolved = await resolveWorkspacePath(input.workspaceRoot, params.path)
      if (!resolved.ok) return rejection(resolved.code, resolved.message, params.path)
      let info
      try {
        info = await stat(resolved.path)
      } catch {
        return rejection("not_found", `"${params.path}" does not exist.`, params.path)
      }
      if (!info.isFile()) return rejection("not_a_file", `"${params.path}" is not a regular file.`, params.path)
      const content = await readFile(resolved.path, "utf8")
      return okText(boundedText(sliceLines(content, params.offset, params.limit), input.caps.readChars))
    }),
  }
}

function sliceLines(content: string, offset: number | undefined, limit: number | undefined): string {
  if (offset === undefined && limit === undefined) return content
  const lines = content.split("\n")
  const start = Math.max(0, (offset ?? 1) - 1)
  const end = limit === undefined ? lines.length : start + limit
  return lines.slice(start, end).join("\n")
}
