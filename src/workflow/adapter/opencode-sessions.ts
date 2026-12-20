import type { Plugin } from "@opencode/plugin"
import type { Warn } from "../../hooks"
import type { TranscriptEntry, TranscriptReader } from "../../task/output"
import type { WorkflowSessionPort } from "./types"

type Context = Pick<Plugin.Context, "event"> & {
  readonly session: Pick<Plugin.Context["session"], "create" | "prompt" | "interrupt" | "wait" | "get" | "context">
}

const SESSION_EVENTS = [
  "session.execution.started", "session.execution.succeeded", "session.execution.failed",
  "session.execution.interrupted", "session.deleted", "session.step.started",
] as const
const RESUBSCRIBE_DELAY_MS = 1000
/** 플러그인이 노드 세션에 보낸 프롬프트의 표시이다. 사람의 입력이 아니므로 사용자 Stop을 풀지 않는다(`runtime/user-stop.ts`). */
export const WORKFLOW_PROMPT_METADATA = "opencode-omo-plugin.workflow"

export function createWorkflowSessionPort(ctx: Context, warn: Warn): WorkflowSessionPort {
  // opencode는 interrupt API의 중단을 모두 `reason: "user"`로 알린다(opencode core `session/execution.ts`). 플러그인이 보낸 중단은
  // 사용자 Stop이 아니므로, 그 사건이 올 때까지 세션을 기억한다.
  // 같은 세션에 여러 번 보낼 수 있으므로 호출마다 센다. 아무것도 멈추지 못한 호출은 자기 몸만 뺀다(실측 E122: 멈춘 노드의
  // 두 번째 interrupt가 처음 interrupt의 표시를 지워서 그 사건이 사용자 Stop이 되었다).
  const own = new Map<string, number>()
  const forget = (sessionID: string) => {
    const count = own.get(sessionID) ?? 0
    if (count <= 1) own.delete(sessionID)
    else own.set(sessionID, count - 1)
    return count > 0
  }
  return {
    create: (input) => ctx.session.create(input),
    async prompt(input) { await ctx.session.prompt({ ...input, metadata: { [WORKFLOW_PROMPT_METADATA]: true } }) },
    async interrupt(sessionID) {
      own.set(sessionID, (own.get(sessionID) ?? 0) + 1)
      const { interrupted } = await ctx.session.interrupt({ sessionID }).catch((error: unknown) => {
        forget(sessionID)
        throw error
      })
      if (!interrupted) forget(sessionID)
      return interrupted
    },
    ownInterrupt: forget,
    wait: (sessionID) => ctx.session.wait({ sessionID }),
    async get(sessionID) {
      try {
        return await ctx.session.get({ sessionID })
      } catch (error) {
        if (error instanceof Error && "_tag" in error && error._tag === "Session.NotFoundError") return undefined
        throw error
      }
    },
    async lastAssistantText(sessionID) {
      // `context`는 요청에 들어가는 순서이다. HTTP `/message`의 최신순과 다르다.
      const messages = await ctx.session.context({ sessionID })
      return messages.findLast((message) => message.type === "assistant")?.content
        .flatMap((part) => part.type === "text" ? [part.text] : []).join("\n")
    },
    subscribe: (listener) => subscribeUntilStopped(
      (signal) => ctx.event.subscribe({ signal, types: SESSION_EVENTS }),
      ({ type, data }) => listener({ type, sessionID: data.sessionID }),
      warn,
    ),
  }
}

/**
 * `task_output`의 tail·full이 읽는 자식 세션 기록이다(omo `TranscriptEntry`). assistant 메시지의 text part를 한 줄로, 끝난 tool part를
 * 도구 이름 줄로 둔다. 지운 세션은 빈 기록이다.
 */
export function createTranscriptReader(session: Pick<Plugin.Context["session"], "context">): TranscriptReader {
  return async (sessionID) => {
    const messages = await session.context({ sessionID }).catch((error: unknown) => {
      if (error instanceof Error && "_tag" in error && error._tag === "Session.NotFoundError") return []
      throw error
    })
    return messages.flatMap((message): TranscriptEntry[] => {
      if (message.type !== "assistant") return []
      const text = message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("")
      const tools = message.content.flatMap((part): TranscriptEntry[] =>
        part.type === "tool" && (part.state.status === "completed" || part.state.status === "error")
          ? [{ kind: "tool", tool: part.name, is_error: part.state.status === "error" }] : [])
      return [...(text.length > 0 ? [{ kind: "assistant" as const, text }] : []), ...tools]
    })
  }
}

/**
 * 사건 구독을 멈출 때까지 연다. 사건 하나의 처리 실패는 알리고 다음 사건을 받는다. 스트림이 끝나거나 실패하면 다시 연다.
 * 노드 세션 사건(self-resume, 세션 삭제)과 사용자 Stop 사건(`runtime/user-stop.ts`)이 쓴다.
 */
export function subscribeUntilStopped<E>(
  open: (signal: AbortSignal) => AsyncIterable<E>,
  listener: (event: E) => void | Promise<void>,
  warn: Warn,
): () => void {
  const controller = new AbortController()
  const { signal } = controller
  void (async () => {
    while (!signal.aborted) {
      let delivered = false
      try {
        for await (const event of open(signal)) {
          if (signal.aborted) return
          delivered = true
          try {
            await listener(event)
          } catch (error) {
            await warn(error)
          }
        }
      } catch (error) {
        if (signal.aborted) return
        await warn(error)
      }
      // 사건 없이 끝난 스트림은 잠깐 기다린 뒤 다시 연다. 바로 끝나는 스트림으로 쉬지 않고 돌지 않는다.
      if (!delivered) await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, RESUBSCRIBE_DELAY_MS)
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve() }, { once: true })
      })
    }
  })()
  return () => controller.abort()
}
