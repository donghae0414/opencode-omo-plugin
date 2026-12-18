import type { Plugin } from "@opencode/plugin"
import type { Warn } from "../../hooks"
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
  const own = new Set<string>()
  return {
    create: (input) => ctx.session.create(input),
    async prompt(input) { await ctx.session.prompt({ ...input, metadata: { [WORKFLOW_PROMPT_METADATA]: true } }) },
    async interrupt(sessionID) {
      own.add(sessionID)
      const { interrupted } = await ctx.session.interrupt({ sessionID }).catch((error: unknown) => {
        own.delete(sessionID)
        throw error
      })
      if (!interrupted) own.delete(sessionID)
      return interrupted
    },
    ownInterrupt: (sessionID) => own.delete(sessionID),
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
    subscribe(listener) {
      const controller = new AbortController()
      const { signal } = controller
      // 사건 하나의 실패나 끝난 스트림이 self-resume과 세션 삭제 사건을 끊지 않게, 구독을 멈출 때까지 다시 연다.
      void (async () => {
        while (!signal.aborted) {
          let delivered = false
          try {
            for await (const { type, data } of ctx.event.subscribe({ signal, types: SESSION_EVENTS })) {
              if (signal.aborted) return
              delivered = true
              try {
                listener({ type, sessionID: data.sessionID })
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
    },
  }
}
