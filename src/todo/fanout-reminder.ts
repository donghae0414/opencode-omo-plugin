import type { SessionContext } from "@opencode/plugin/promise/session"
import { TODO_FANOUT_REMINDER } from "../ultrawork/directive.ts"
import { ultraworkArming } from "../ultrawork/inject.ts"
import { prepareTodoArguments } from "./normalize.ts"

type RequestMessage = SessionContext["messages"][number]
type Part = RequestMessage["content"][number]
type ToolResult = Extract<Part, { readonly type: "tool-result" }>

const TASK_ADDING_OPS: ReadonlySet<unknown> = new Set(["init", "append"])

function addsTasks(input: unknown) {
  const prepared = prepareTodoArguments(input)
  return typeof prepared === "object" && prepared !== null && TASK_ADDING_OPS.has((prepared as Record<string, unknown>).op)
}

function withReminder(part: ToolResult): ToolResult | undefined {
  const { result } = part
  if (result.type === "text" && typeof result.value === "string")
    return { ...part, result: { ...result, value: `${result.value}\n\n${TODO_FANOUT_REMINDER}` } }
  if (result.type === "content")
    return { ...part, result: { ...result, value: [...result.value, { type: "text", text: TODO_FANOUT_REMINDER }] } }
  return undefined
}

/**
 * context 훅이다. ultrawork로 무장한 세션에서 처음 성공한 todo `init`·`append` 결과 하나에 fan-out 리마인더를 붙인다.
 * 무장은 지시문 주입과 같은 함수(`ultraworkArming`)로 판단한다. 무장한 메시지보다 뒤의 todo 결과만 센다.
 * 이 훅은 아무것도 저장하지 않는다. 요청마다 활성 기록에서 같은 결과를 다시 찾는다. 그래서 리마인더는 같은 결과에
 * 계속 붙어 있고, 뒤의 todo 결과는 리마인더를 받지 않는다. 압축이 그 결과를 요약으로 바꾸면, 다음에 무장한
 * 메시지 뒤의 첫 todo 결과가 리마인더를 받는다.
 */
export function addTodoFanoutReminder(event: SessionContext) {
  const start = event.messages.findIndex((message) => ultraworkArming(message) !== undefined)
  if (start === -1) return
  const adding = new Set<string>()
  for (let index = start; index < event.messages.length; index++) {
    const message = event.messages[index]!
    for (const part of message.content) {
      if (part.type === "tool-call" && part.name === "todo" && addsTasks(part.input)) adding.add(part.id)
      if (part.type !== "tool-result" || !adding.has(part.id) || part.result.type === "error") continue
      const reminded = withReminder(part)
      if (reminded === undefined) return
      event.messages[index] = { ...message, content: message.content.map((each) => (each === part ? reminded : each)) } as RequestMessage
      return
    }
  }
}
