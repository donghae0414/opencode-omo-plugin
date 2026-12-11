import type { Plugin } from "@opencode/plugin"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { safeHook } from "../hooks.ts"
import type { Log, Warn } from "../hooks.ts"
import { TODO_FANOUT_REMINDER } from "../ultrawork/directive.ts"
import { storedUltraworkArming } from "../ultrawork/inject.ts"
import { prepareTodoArguments } from "./normalize.ts"

type Context = Pick<Plugin.Context, "tool" | "event"> & { readonly session: Pick<Plugin.Context["session"], "context"> }
type AfterExecute = ToolHooks["execute.after"]
type Completed = Extract<AfterExecute, { readonly status: "completed" }>
type Content = Exclude<Completed["result"]["content"], string | undefined>[number]

const TASK_ADDING_OPS: ReadonlySet<unknown> = new Set(["init", "append"])

function taskAddingOp(input: unknown) {
  const prepared = prepareTodoArguments(input)
  const op = typeof prepared === "object" && prepared !== null ? (prepared as Record<string, unknown>).op : undefined
  return TASK_ADDING_OPS.has(op) ? op : undefined
}

// opencode가 hook 뒤에 결과를 저장할 때 하는 변환(core tool/runtime.ts normalizeContent)과 같다. 문자열 결과는
// text 블록 하나가 되고 바이트가 바뀌지 않는다. content가 없으면 output을 문자열로 바꾼다.
function blocks({ content, output }: Completed["result"]): Content[] {
  if (typeof content === "string") return [{ type: "text", text: content }]
  if (content !== undefined && content.length > 0) return [...content]
  if (typeof output === "string") return [{ type: "text", text: output }]
  try {
    return [{ type: "text", text: JSON.stringify(output) ?? String(output) }]
  } catch { // no-excuse-ok: catch -- opencode's stringify falls back to String the same way
    return [{ type: "text", text: String(output) }]
  }
}

/**
 * omo의 todo fan-out 리마인더이다. ultrawork로 무장한 세션에서 성공한 todo `init`·`append` 결과에 리마인더를
 * 별도 text 블록으로 붙인다. 세션마다 한 번만 붙인다.
 * omo처럼 "이미 줬음" 기록은 메모리의 Set에 둔다. 서버를 다시 시작하면 기록이 없어진다. 압축이 끝나면
 * (`session.compaction.ended`) 그 세션의 기록을 지운다. 실패한 압축은 기록을 지우지 않는다. 세션을 지우면 기록도 지운다.
 * 무장은 저장한 메시지에서 지시문 주입과 같은 규칙으로 도출한다.
 * 결과는 tool `execute.after` 훅에서 바꾼다. opencode는 바꾼 결과를 세션에 저장하고 TUI와 모델에 보여 준다.
 * todo 도구는 goal 리마인더를 결과의 별도 블록으로 넣으므로, fan-out 블록은 omo처럼 goal 리마인더 뒤에 온다.
 * omo처럼 리마인더를 붙일 때마다 로그 한 줄(sessionID와 op)을 남긴다.
 */
export async function registerTodoFanoutReminder(ctx: Context, { warn, log }: { readonly warn: Warn; readonly log: Log }) {
  const reminded = new Set<string>()
  await ctx.tool.hook("execute.after", safeHook(warn, async (event: AfterExecute) => {
    if (event.tool !== "todo" || event.status !== "completed") return
    const op = taskAddingOp(event.input)
    if (op === undefined) return
    if (reminded.has(event.sessionID)) return
    const messages = await ctx.session.context({ sessionID: event.sessionID })
    if (!messages.some((message) => storedUltraworkArming(message) !== undefined)) return
    // 다른 todo 호출이 같은 세션에서 기다리는 동안 리마인더를 받았을 수 있다.
    if (reminded.has(event.sessionID)) return
    reminded.add(event.sessionID)
    log(`todo-fanout-reminder injected ${JSON.stringify({ sessionID: event.sessionID, op })}`)
    event.result = { ...event.result, content: [...blocks(event.result), { type: "text", text: TODO_FANOUT_REMINDER }] }
  }))
  const events = ctx.event.subscribe({ types: ["session.compaction.ended", "session.deleted"] })
  void safeHook(warn, async () => {
    for await (const event of events) reminded.delete(event.data.sessionID)
  })()
}
