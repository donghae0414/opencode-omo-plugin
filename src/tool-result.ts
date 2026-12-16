import type { ToolHooks } from "@opencode/plugin/promise/tool"

type Completed = Extract<ToolHooks["execute.after"], { readonly status: "completed" }>
export type ResultBlock = Exclude<Completed["result"]["content"], string | undefined>[number]

// opencode가 hook 뒤에 결과를 저장할 때 하는 변환(core tool/runtime.ts normalizeContent)과 같다. 문자열 결과는
// text 블록 하나가 되고 바이트가 바뀌지 않는다. content가 없으면 output을 문자열로 바꾼다.
export function resultBlocks({ content, output }: Completed["result"]): ResultBlock[] {
  if (typeof content === "string") return [{ type: "text", text: content }]
  if (content !== undefined && content.length > 0) return [...content]
  if (typeof output === "string") return [{ type: "text", text: output }]
  try {
    return [{ type: "text", text: JSON.stringify(output) ?? String(output) }]
  } catch { // no-excuse-ok: catch -- opencode's stringify falls back to String the same way
    return [{ type: "text", text: String(output) }]
  }
}
